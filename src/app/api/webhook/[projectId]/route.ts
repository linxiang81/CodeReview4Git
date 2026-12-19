import { NextResponse } from "next/server"
import { and, eq, inArray } from "drizzle-orm"
import { getDb } from "@/db"
import { projects, pushEvents, reviewRecords } from "@/db/schema"
import { nowIso } from "@/lib/auth"
import { parsePushPayload, verifySignature, isZeroSha } from "@/lib/webhook-adapters"
import { hasPushTarget } from "@/lib/review-detail-access"
import { getConnection } from "@/lib/git-connections"

export const dynamic = "force-dynamic"

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/webhook/[projectId]">,
) {
  const { projectId: rawId } = await ctx.params
  const projectId = Number(rawId)
  console.log(`[webhook] 收到请求 project=${projectId} ${new Date().toISOString()}`)
  const db = getDb()
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) {
    return NextResponse.json({ error: "项目不存在" }, { status: 404 })
  }
  if (project.deletedAt) {
    return NextResponse.json({ error: "项目已删除" }, { status: 403 })
  }
  if (project.status !== "active") {
    return NextResponse.json({ error: "项目已停用" }, { status: 403 })
  }
  // Git 连接不可用 → 同样拒收 push。
  //
  // 覆盖四种情况：未绑定连接 / 连接已被删除 / 连接已停用 / 凭据解密失败。
  //
  // ⚠️ 不要写成「if (gitConnectionId) { ... }」——未绑定时 gitConnectionId 为 NULL，
  // 整个分支被跳过，push 会穿透到 secret 校验并成功入队，worker 再把它标成失败：
  // 审核记录列表里全是无意义的失败条目。
  const conn = project.gitConnectionId ? getConnection(project.gitConnectionId) : null
  if (!project.gitConnectionId) {
    return NextResponse.json({ error: "项目未绑定 Git 连接" }, { status: 403 })
  }
  if (!conn) {
    return NextResponse.json({ error: "项目绑定的 Git 连接已被删除" }, { status: 403 })
  }
  if (!conn.enabled) {
    return NextResponse.json({ error: "Git 连接已停用" }, { status: 403 })
  }
  const tokenFromUrl = new URL(request.url).searchParams.get("secret")
  const providedSecret = tokenFromUrl ?? ""
  if (!project.webhookSecret || providedSecret !== project.webhookSecret) {
    return NextResponse.json({ error: "secret 不匹配" }, { status: 403 })
  }

  const body = await request.text()
  const verification = verifySignature(project.platform, body, project.webhookSecret, request.headers)
  if (!verification.ok) {
    return NextResponse.json({ error: verification.reason }, { status: 403 })
  }

  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(body)
  } catch {
    return NextResponse.json({ error: "payload 不是合法 JSON" }, { status: 400 })
  }

  const parsed = parsePushPayload(project.platform, payload)
  if ("error" in parsed) {
    return NextResponse.json({ ok: true, ignored: parsed.error })
  }

  // 分支删除：忽略（不记 push_event、不建审核）
  if (isZeroSha(parsed.after)) {
    return NextResponse.json({ ok: true, ignored: "branch_deleted" })
  }

  db.insert(pushEvents)
    .values({
      projectId,
      branch: parsed.branch,
      beforeSha: parsed.before,
      afterSha: parsed.after,
      commitCount: parsed.commitCount,
      pusherName: parsed.pusherName,
      pusherEmail: parsed.pusherEmail,
      authorsJson: JSON.stringify(parsed.authors),
      receivedAt: nowIso(),
    })
    .run()

  // 项目关闭了代码审核：保留 push_event 记录，但不再创建审核任务。
  // 重新读库而非复用前面的 project 对象，避免「刚关闭开关」与入队之间的竞态。
  const fresh = db
    .select({ codeReviewEnabled: projects.codeReviewEnabled })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get()
  if (!fresh?.codeReviewEnabled) {
    return NextResponse.json({ ok: true, ignored: "code_review_disabled" })
  }

  // 首推的全 0 before 不代表实际基准，按分支分别去重
  const dup = db
    .select({ id: reviewRecords.id })
    .from(reviewRecords)
    .where(
      and(
        eq(reviewRecords.projectId, projectId),
        eq(reviewRecords.fromRef, parsed.before),
        eq(reviewRecords.toRef, parsed.after),
        isZeroSha(parsed.before) ? eq(reviewRecords.branch, parsed.branch) : undefined,
        inArray(reviewRecords.status, ["queued", "running", "success"]),
        // 判重只在 push 源头之间比较：手动 commit 对比也用 from_ref/to_ref 落库，
        // 若不隔离，手动记录会挡住后续的 push 投递（push 被判 duplicate 跳过，
        // existingId 指向手动记录）。
        hasPushTarget,
      ),
    )
    .get()
  if (dup) {
    db.insert(reviewRecords)
      .values({
        projectId,
        triggerType: "push",
        fromRef: parsed.before,
        toRef: parsed.after,
        branch: parsed.branch,
        mainAuthorName: parsed.pusherName,
        mainAuthorEmail: parsed.pusherEmail,
        authorsJson: JSON.stringify(parsed.authors),
        status: "skipped",
        skipReason: "duplicate",
        queuedAt: nowIso(),
        createdAt: nowIso(),
      })
      .run()
    return NextResponse.json({ ok: true, skipped: "duplicate", existingId: dup.id }, { status: 202 })
  }

  const inserted = db
    .insert(reviewRecords)
    .values({
      projectId,
      triggerType: "push",
      fromRef: parsed.before,
      toRef: parsed.after,
      branch: parsed.branch,
      mainAuthorName: parsed.pusherName,
      mainAuthorEmail: parsed.pusherEmail,
      authorsJson: JSON.stringify(parsed.authors),
      status: "queued",
      queuedAt: nowIso(),
      createdAt: nowIso(),
    })
    .run()
  const recordId = Number(inserted.lastInsertRowid)
  console.log(`[webhook] 处理完成 project=${projectId} record=${recordId} ${new Date().toISOString()}`)

  // 唤醒 worker（若在运行）
  try {
    const { notifyWorker } = await import("@/lib/worker")
    notifyWorker()
  } catch {
    // worker 未部署时由轮询兜底
  }

  return NextResponse.json({ ok: true, recordId }, { status: 202 })
}
