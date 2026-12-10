import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { projects, reviewRecords } from "@/db/schema"
import { requireUser, AuthError, nowIso } from "@/lib/auth"
import { getReviewsDir } from "@/lib/data-dir"
import path from "node:path"
import fs from "node:fs"

export async function GET(request: Request, ctx: RouteContext<"/api/reviews/[id]">) {
  try {
    await requireUser()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  const { id } = await ctx.params
  const recordId = Number(id)
  const db = getDb()
  const record = db.select().from(reviewRecords).where(eq(reviewRecords.id, recordId)).get()
  if (!record) return NextResponse.json({ error: "记录不存在" }, { status: 404 })
  const project = db.select().from(projects).where(eq(projects.id, record.projectId)).get()
  let output: unknown = null
  if (record.reportPath && fs.existsSync(record.reportPath)) {
    try {
      output = JSON.parse(fs.readFileSync(record.reportPath, "utf8"))
    } catch {
      output = null
    }
  }
  return NextResponse.json({ record, project, output })
}

export async function POST(request: Request, ctx: RouteContext<"/api/reviews/[id]">) {
  try {
    await requireUser()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  const { id } = await ctx.params
  const recordId = Number(id)
  const db = getDb()
  const record = db.select().from(reviewRecords).where(eq(reviewRecords.id, recordId)).get()
  if (!record) return NextResponse.json({ error: "记录不存在" }, { status: 404 })
  if (record.status !== "failed" && record.status !== "skipped") {
    return NextResponse.json({ error: "仅失败/跳过的记录可重试" }, { status: 400 })
  }
  // 项目已归档：重试必然失败（凭据与本地仓库都已清理），直接拦下
  const project = db.select().from(projects).where(eq(projects.id, record.projectId)).get()
  if (!project) {
    return NextResponse.json({ error: "关联项目不存在" }, { status: 400 })
  }
  if (project.deletedAt) {
    return NextResponse.json({ error: "项目已删除，无法重试" }, { status: 400 })
  }
  const inserted = db
    .insert(reviewRecords)
    .values({
      projectId: record.projectId,
      triggerType: "retry",
      fromRef: record.fromRef,
      toRef: record.toRef,
      commitSha: record.commitSha,
      branch: record.branch,
      mainAuthorName: record.mainAuthorName,
      mainAuthorEmail: record.mainAuthorEmail,
      authorsJson: record.authorsJson,
      llmConfigId: record.llmConfigId,
      retryOfId: record.id,
      status: "queued",
      queuedAt: nowIso(),
      createdAt: nowIso(),
    })
    .run()
  try {
    const { notifyWorker } = await import("@/lib/worker")
    notifyWorker()
  } catch {
    // 忽略
  }
  return NextResponse.json({ ok: true, recordId: Number(inserted.lastInsertRowid) }, { status: 202 })
}
