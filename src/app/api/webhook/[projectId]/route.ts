import { NextResponse } from "next/server"
import { and, eq, inArray } from "drizzle-orm"
import { getDb } from "@/db"
import { projects, pushEvents, reviewRecords } from "@/db/schema"
import { nowIso } from "@/lib/auth"
import { parsePushPayload, verifySignature, isZeroSha } from "@/lib/webhook-adapters"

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
  if (project.status !== "active") {
    return NextResponse.json({ error: "项目已停用" }, { status: 403 })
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

  // 新分支首推：记 push_event + 审核记 skipped
  const isNewBranch = isZeroSha(parsed.before)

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

  if (isNewBranch) {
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
        skipReason: "new_branch_first_push",
        queuedAt: nowIso(),
        createdAt: nowIso(),
      })
      .run()
    return NextResponse.json({ ok: true, skipped: "new_branch_first_push" }, { status: 202 })
  }

  // 去重：同仓库相同 (before, after) 已有 queued/running/success
  const dup = db
    .select({ id: reviewRecords.id })
    .from(reviewRecords)
    .where(
      and(
        eq(reviewRecords.projectId, projectId),
        eq(reviewRecords.fromRef, parsed.before),
        eq(reviewRecords.toRef, parsed.after),
        inArray(reviewRecords.status, ["queued", "running", "success"]),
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

