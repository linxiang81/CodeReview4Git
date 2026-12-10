import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { projects, reviewRecords } from "@/db/schema"
import { requireAdmin, AuthError, nowIso } from "@/lib/auth"
import { ARCHIVED_PROJECT_MESSAGE } from "@/lib/project-deletion"

const createSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("branch"),
    fromBranch: z.string().min(1).max(128),
    toBranch: z.string().min(1).max(128),
  }),
  z.object({
    mode: z.literal("commit"),
    fromCommit: z.string().regex(/^[0-9a-fA-F]{6,40}$/).optional(),
    toCommit: z.string().regex(/^[0-9a-fA-F]{6,40}$/),
  }),
])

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
  } else {
    if (parsed.data.fromCommit) values.fromRef = parsed.data.fromCommit
    values.commitSha = parsed.data.toCommit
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
