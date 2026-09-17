import { NextResponse } from "next/server"
import { asc, eq } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { projects } from "@/db/schema"
import { requireUser, requireAdmin, AuthError, nowIso } from "@/lib/auth"
import { encryptSecret } from "@/lib/crypto"
import { cloneProject, makeWebhookSecret } from "@/lib/git"
import { getReposDir } from "@/lib/data-dir"
import { slugify } from "@/lib/slug"
import path from "node:path"

export async function GET() {
  try {
    await requireUser()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  const db = getDb()
  const rows = db.select().from(projects).orderBy(asc(projects.id)).all()
  return NextResponse.json({ projects: rows })
}

const createSchema = z.object({
  name: z.string().min(1).max(64),
  gitUrl: z.string().min(1).max(512),
  authType: z.enum(["https", "ssh"]),
  username: z.string().optional().nullable(),
  password: z.string().optional().nullable(),
  sshKey: z.string().optional().nullable(),
  platform: z.enum(["gitea", "gitlab", "github"]),
  apiBaseUrl: z.string().url().optional().nullable(),
  defaultBranch: z.string().optional().nullable(),
  llmConfigId: z.number().int().positive().optional().nullable(),
})

export async function POST(request: Request) {
  try {
    await requireAdmin()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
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
  const data = parsed.data
  // HTTPS 必须是 http(s) URL；SSH 允许 ssh:// URL 或 scp 形式（git@host:path）
  if (data.authType === "https" && !/^https?:\/\/.+/.test(data.gitUrl)) {
    return NextResponse.json({ error: "HTTPS 认证的仓库地址必须以 http(s):// 开头" }, { status: 400 })
  }
  if (data.authType === "ssh" && !/^(ssh:\/\/.+|[^@\s]+@[^:\s]+:.+)$/.test(data.gitUrl)) {
    return NextResponse.json(
      { error: "SSH 仓库地址需为 git@host:path 或 ssh://URL 形式" },
      { status: 400 },
    )
  }
  if (data.authType === "https" && !data.password) {
    return NextResponse.json({ error: "HTTPS 认证需要填写密码或 token" }, { status: 400 })
  }
  if (data.authType === "ssh" && !data.sshKey) {
    return NextResponse.json({ error: "SSH 认证需要填写私钥" }, { status: 400 })
  }
  const db = getDb()
  let slug = slugify(data.name)
  let attempt = 1
  while (db.select().from(projects).where(eq(projects.slug, slug)).get()) {
    slug = `${slugify(data.name)}-${++attempt}`
  }
  const inserted = db
    .insert(projects)
    .values({
      name: data.name,
      slug,
      gitUrl: data.gitUrl,
      authType: data.authType,
      usernameEnc: data.username ? encryptSecret(data.username) : null,
      passwordEnc: data.password ? encryptSecret(data.password) : null,
      sshKeyEnc: data.sshKey ? encryptSecret(data.sshKey) : null,
      platform: data.platform,
      apiBaseUrl: data.apiBaseUrl ?? null,
      defaultBranch: data.defaultBranch ?? null,
      webhookSecret: makeWebhookSecret(),
      llmConfigId: data.llmConfigId ?? null,
      status: "active",
      localPath: null,
      createdAt: nowIso(),
    })
    .run()
  const projectId = Number(inserted.lastInsertRowid)

  const localPath = path.join(getReposDir(), slug)
  const creds = {
    authType: data.authType,
    usernameEnc: data.username ? encryptSecret(data.username) : null,
    passwordEnc: data.password ? encryptSecret(data.password) : null,
    sshKeyEnc: data.sshKey ? encryptSecret(data.sshKey) : null,
  }
  const clone = await cloneProject(data.gitUrl, creds, localPath)
  if (clone.ok) {
    db.update(projects).set({ localPath }).where(eq(projects.id, projectId)).run()
  } else {
    db.delete(projects).where(eq(projects.id, projectId)).run()
    return NextResponse.json({ error: `克隆失败: ${clone.message}` }, { status: 400 })
  }

  let webhookWarning: string | null = null
  try {
    const { syncWebhookForProject } = await import("@/lib/platforms")
    const hookResult = await syncWebhookForProject(projectId)
    if (!hookResult.ok) {
      webhookWarning = `webhook 自动注册失败（可手动配置）: ${hookResult.message}`
    }
  } catch (e) {
    webhookWarning = `webhook 自动注册异常: ${(e as Error).message}`
  }
  return NextResponse.json({ ok: true, id: projectId, slug, webhookWarning })
}
