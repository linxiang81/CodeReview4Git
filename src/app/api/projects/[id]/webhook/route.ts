import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { projects } from "@/db/schema"
import { requireAdmin, AuthError } from "@/lib/auth"
import { syncWebhookForProject, unregisterWebhook } from "@/lib/platforms"
import { ARCHIVED_PROJECT_MESSAGE } from "@/lib/project-deletion"

export async function POST(request: Request, ctx: RouteContext<"/api/projects/[id]/webhook">) {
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

  let body: { action?: string } = {}
  try {
    body = await request.json()
  } catch {
    // 默认重注册
  }
  if (body.action === "unregister") {
    const result = await unregisterWebhook(project)
    if (result.ok) {
      db.update(projects).set({ webhookPlatformId: null }).where(eq(projects.id, projectId)).run()
    }
    return NextResponse.json(result)
  }
  const result = await syncWebhookForProject(projectId)
  return NextResponse.json(result)
}

export async function GET(request: Request, ctx: RouteContext<"/api/projects/[id]/webhook">) {
  try {
    await requireAdmin()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  const { id } = await ctx.params
  const projectId = Number(id)
  const db = getDb()
  const project = db
    .select({
      webhookPlatformId: projects.webhookPlatformId,
      webhookSecret: projects.webhookSecret,
      deletedAt: projects.deletedAt,
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get()
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 })
  if (project.deletedAt) {
    return NextResponse.json({ error: ARCHIVED_PROJECT_MESSAGE }, { status: 409 })
  }
  const { getBaseUrl } = await import("@/lib/settings")
  return NextResponse.json({
    registered: !!project.webhookPlatformId,
    platformHookId: project.webhookPlatformId,
    callbackUrl: project.webhookSecret
      ? `${getBaseUrl()}/api/webhook/${projectId}?secret=${project.webhookSecret}`
      : `${getBaseUrl()}/api/webhook/${projectId}`,
  })
}
