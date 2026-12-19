import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { projects, reviewRecords } from "@/db/schema"
import { requireAdmin, AuthError, nowIso } from "@/lib/auth"
import { manualReviewSchema } from "@/lib/manual-review-schema"
import { ARCHIVED_PROJECT_MESSAGE } from "@/lib/project-deletion"
import { resolveRef, resolveCommitish } from "@/lib/git-scope"
import { normalizeFullCommitSha } from "@/lib/commit-dedup"

const createSchema = manualReviewSchema

export async function POST(request: Request, ctx: RouteContext<"/api/projects/[id]/reviews">) {
  try {
    await requireAdmin()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  const { id } = await ctx.params
  const projectId = Number(id)
  const db = getDb()
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 })
  if (project.deletedAt) {
    return NextResponse.json({ error: ARCHIVED_PROJECT_MESSAGE }, { status: 409 })
  }
  if (!project.localPath) {
    return NextResponse.json({ error: "项目尚未克隆" }, { status: 400 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "请求体格式错误" }, { status: 400 })
  }
  const parsed = createSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join("; ") },
      { status: 400 },
    )
  }

  const values: typeof reviewRecords.$inferInsert = {
    projectId,
    triggerType: parsed.data.mode === "branch" ? "manual_branch" : "manual_commit",
    branch: parsed.data.mode === "branch" ? parsed.data.toBranch : null,
    mainAuthorName: null,
    mainAuthorEmail: null,
    status: "queued",
    queuedAt: nowIso(),
    createdAt: nowIso(),
  }
  if (parsed.data.mode === "branch") {
    values.fromRef = parsed.data.fromBranch
    values.toRef = parsed.data.toBranch
    // 目标 commit id 尽早落库（复用 commit_sha 列）：排队期间 push 的
    // 同 commit 去重才能命中这条手动分支审核。这里只是入队快照，worker fetch 后
    // 会按分支最新 tip 重新解析并回写；解析不到也由 worker 解析。to_ref 仍保留
    // 分支名用于展示与重试。
    try {
      const ref = await resolveRef(project.localPath, parsed.data.toBranch)
      const sha = ref ? await resolveCommitish(project.localPath, ref) : null
      values.commitSha = normalizeFullCommitSha(sha)
    } catch {
      // 忽略：交给 worker 解析
    }
  } else {
    // commitSha 始终记录目标提交（供「按提交查看」反查）
    values.commitSha = parsed.data.toCommit
    // 填了起始 commit → 记录为区间范围（from..to），与 push 同一套语义；
    // 未填 → 只留 commitSha，worker 走单提交模式
    if (parsed.data.fromCommit) {
      values.fromRef = parsed.data.fromCommit
      values.toRef = parsed.data.toCommit
    }
    // 短 SHA 在本仓库能解析时规范为完整 SHA，便于同 commit 去重比较
    try {
      const sha = await resolveCommitish(project.localPath, parsed.data.toCommit)
      const normalized = normalizeFullCommitSha(sha)
      if (normalized) {
        values.commitSha = normalized
        if (values.toRef) values.toRef = normalized
      }
    } catch {
      // 忽略：交给 worker 解析
    }
  }
  const inserted = db.insert(reviewRecords).values(values).run()
  const recordId = Number(inserted.lastInsertRowid)
  try {
    const { notifyWorker } = await import("@/lib/worker")
    notifyWorker()
  } catch {
    // 忽略
  }
  return NextResponse.json({ ok: true, recordId }, { status: 202 })
}
