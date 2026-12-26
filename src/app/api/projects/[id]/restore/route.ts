import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { projects } from "@/db/schema"
import { requireAdmin, AuthError } from "@/lib/auth"
import { findMissingConfigIds } from "@/lib/notification-configs"
import { restoreProject } from "@/lib/project-deletion"
import { PROJECT_BUSY_MESSAGE, ProjectBusyError } from "@/lib/project-lock"

const restoreSchema = z.object({
  gitConnectionId: z.number().int().positive(),
  llmConfigId: z.number().int().positive().optional().nullable(),
  notifyConfigIds: z.array(z.number().int().positive()).max(20).optional(),
})

/**
 * 恢复已删除（归档）的项目。
 *
 * 归档时 Git 连接已解绑，所以恢复必须重新选择一条连接。
 */
export async function POST(request: Request, ctx: RouteContext<"/api/projects/[id]/restore">) {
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
  if (!project.deletedAt) {
    return NextResponse.json({ error: "项目未被删除，无需恢复" }, { status: 400 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "请求体格式错误" }, { status: 400 })
  }
  const parsed = restoreSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join("; ") },
      { status: 400 },
    )
  }
  const data = parsed.data
  if (data.notifyConfigIds && data.notifyConfigIds.length > 0) {
    const missing = findMissingConfigIds(data.notifyConfigIds, db)
    if (missing.length > 0) {
      return NextResponse.json({ error: `通知配置不存在: ${missing.join(", ")}` }, { status: 400 })
    }
  }

  let result
  try {
    result = await restoreProject(projectId, data, db)
  } catch (e) {
    if (e instanceof ProjectBusyError) {
      return NextResponse.json({ error: PROJECT_BUSY_MESSAGE }, { status: 409 })
    }
    throw e
  }
  if (!result.ok) {
    return NextResponse.json({ error: result.message, ok: false }, { status: 400 })
  }
  let scheduleWarning: string | null = null
  const { SCHEDULE_SYNC_FAILED_WARNING, syncProjectSchedule, toErrorMessage } =
    await import("@/lib/scheduled-review")
  try {
    await syncProjectSchedule(projectId)
  } catch (e) {
    scheduleWarning = SCHEDULE_SYNC_FAILED_WARNING
    console.error(`[schedule] 恢复项目 ${projectId} 同步定时任务失败:`, toErrorMessage(e))
  }
  return NextResponse.json({ ...result, ok: true, scheduleWarning })
}
