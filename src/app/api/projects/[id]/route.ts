import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { projects, reviewRecords, pushEvents, projectNotifyConfigs } from "@/db/schema"
import { requireAdmin, AuthError } from "@/lib/auth"
import { encryptSecret } from "@/lib/crypto"
import { findMissingConfigIds, setProjectNotifyConfigs } from "@/lib/notification-configs"
import { testConnection, fetchProject, runGit, cloneProject } from "@/lib/git"
import { getReposDir } from "@/lib/data-dir"
import fs from "node:fs"
import path from "node:path"

async function guard() {
  try {
    await requireAdmin()
    return null
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
}

const patchSchema = z.object({
  name: z.string().min(1).max(64).optional(),
  // gitUrl 不接受修改：仓库地址创建后锁定，改地址需删除重建
  platform: z.enum(["gitea", "gitlab", "github"]).optional(),
  apiBaseUrl: z.string().max(256).optional().nullable(),
  defaultBranch: z.string().optional().nullable(),
  authType: z.enum(["https", "ssh"]).optional(),
  llmConfigId: z.number().int().positive().optional().nullable(),
  // 通知配置多选；空数组 = 不通知
  notifyConfigIds: z.array(z.number().int().positive()).max(20).optional(),
  status: z.enum(["active", "disabled"]).optional(),
  username: z.string().optional().nullable(),
  password: z.string().optional().nullable(),
  sshKey: z.string().optional().nullable(),
})

export async function PATCH(request: Request, ctx: RouteContext<"/api/projects/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const projectId = Number(id)
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "请求体格式错误" }, { status: 400 })
  }
  const parsed = patchSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join("; ") },
      { status: 400 },
    )
  }
  const db = getDb()
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 })
  const { name, platform, apiBaseUrl, defaultBranch, authType, llmConfigId, notifyConfigIds, status, username, password, sshKey } = parsed.data
  if (notifyConfigIds !== undefined) {
    const missing = findMissingConfigIds(notifyConfigIds, db)
    if (missing.length > 0) {
      return NextResponse.json(
        { error: `通知配置不存在: ${missing.join(", ")}` },
        { status: 400 },
      )
    }
  }
  const updates: Record<string, unknown> = {}
  if (name !== undefined) updates.name = name
  if (platform !== undefined) updates.platform = platform
  if (apiBaseUrl !== undefined) updates.apiBaseUrl = apiBaseUrl
  if (defaultBranch !== undefined) updates.defaultBranch = defaultBranch
  if (authType !== undefined) updates.authType = authType
  if (llmConfigId !== undefined) updates.llmConfigId = llmConfigId
  if (status !== undefined) updates.status = status
  if (username !== undefined) updates.usernameEnc = username ? encryptSecret(username) : null
  if (password !== undefined) updates.passwordEnc = password ? encryptSecret(password) : null
  if (sshKey !== undefined) updates.sshKeyEnc = sshKey ? encryptSecret(sshKey) : null
  if (Object.keys(updates).length > 0) {
    db.update(projects).set(updates).where(eq(projects.id, projectId)).run()
  }
  if (notifyConfigIds !== undefined) {
    setProjectNotifyConfigs(projectId, notifyConfigIds, db)
  }
  return NextResponse.json({ ok: true })
}

export async function DELETE(request: Request, ctx: RouteContext<"/api/projects/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const projectId = Number(id)
  const db = getDb()
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 })

  // 注销平台 webhook（尽力而为）
  let hookWarning: string | null = null
  try {
    const { unregisterWebhook } = await import("@/lib/platforms")
    const r = await unregisterWebhook(project)
    if (!r.ok) hookWarning = r.message
  } catch (e) {
    hookWarning = (e as Error).message
  }

  db.delete(reviewRecords).where(eq(reviewRecords.projectId, projectId)).run()
  db.delete(pushEvents).where(eq(pushEvents.projectId, projectId)).run()
  db.delete(projectNotifyConfigs).where(eq(projectNotifyConfigs.projectId, projectId)).run()
  db.delete(projects).where(eq(projects.id, projectId)).run()

  if (project.localPath) {
    try {
      fs.rmSync(project.localPath, { recursive: true, force: true })
    } catch (e) {
      return NextResponse.json({
        ok: true,
        warning: `本地目录删除失败（可手动清理）: ${(e as Error).message}`,
      })
    }
  }
  return NextResponse.json({ ok: true, hookWarning })
}

export async function POST(request: Request, ctx: RouteContext<"/api/projects/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const projectId = Number(id)
  let body: { action?: string } = {}
  try {
    body = await request.json()
  } catch {
    // 允许空请求体
  }
  const db = getDb()
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 })
  const creds = {
    authType: project.authType,
    usernameEnc: project.usernameEnc,
    passwordEnc: project.passwordEnc,
    sshKeyEnc: project.sshKeyEnc,
  }
  if (body.action === "test-connection") {
    const result = await testConnection(project.gitUrl, creds)
    return NextResponse.json(result)
  }
  if (body.action === "fetch") {
    if (!project.localPath) return NextResponse.json({ ok: false, message: "项目未克隆" }, { status: 400 })
    const result = await fetchProject(project.gitUrl, creds, project.localPath)
    return NextResponse.json(result)
  }
  if (body.action === "clone") {
    if (project.localPath && fs.existsSync(path.join(project.localPath, ".git"))) {
      return NextResponse.json({ ok: true, message: "已克隆" })
    }
    const destPath = path.join(getReposDir(), project.slug)
    const result = await cloneProject(project.gitUrl, creds, destPath)
    if (result.ok) {
      db.update(projects).set({ localPath: destPath }).where(eq(projects.id, projectId)).run()
    }
    return NextResponse.json(result)
  }
  if (body.action === "sync" && project.localPath) {
    const r = await runGit(["-C", project.localPath, "status", "--porcelain"])
    const head = await runGit(["-C", project.localPath, "rev-parse", "HEAD"])
    return NextResponse.json({
      ok: r.code === 0 && head.code === 0,
      head: head.stdout.trim() || null,
    })
  }
  return NextResponse.json({ error: "未知操作" }, { status: 400 })
}
