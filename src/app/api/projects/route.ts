import { NextResponse } from "next/server"
import { asc, eq } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { gitConnections, projects } from "@/db/schema"
import { requireUser, requireAdmin, AuthError, nowIso } from "@/lib/auth"
import { cloneProject, makeWebhookSecret } from "@/lib/git"
import { getConnection, resolveCreds, verifyApiCredentials } from "@/lib/git-connections"
import { getReposDir } from "@/lib/data-dir"
import { slugify } from "@/lib/slug"
import { parseOptionalBranchName } from "@/lib/manual-review-schema"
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
  // 带上连接名与启用状态（不含凭据），供列表展示「连接已停用」提示
  const connections = db.select().from(gitConnections).all()
  const connMap = new Map(connections.map((c) => [c.id, c]))
  return NextResponse.json({
    projects: rows.map((p) => {
      const conn = p.gitConnectionId ? connMap.get(p.gitConnectionId) : undefined
      return {
        ...p,
        connectionName: conn?.name ?? null,
        connectionEnabled: conn?.enabled ?? null,
      }
    }),
  })
}

const createSchema = z.object({
  name: z.string().min(1).max(64),
  gitUrl: z.string().min(1).max(512),
  gitConnectionId: z.number().int().positive(),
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
  const parsedDefault = parseOptionalBranchName(data.defaultBranch, "默认分支名")
  if (!parsedDefault.ok) {
    return NextResponse.json({ error: parsedDefault.message }, { status: 400 })
  }
  if (!/^https?:\/\/.+/.test(data.gitUrl)) {
    return NextResponse.json({ error: "仓库地址必须以 http(s):// 开头" }, { status: 400 })
  }
  const db = getDb()
  const connection = getConnection(data.gitConnectionId, db)
  if (!connection) {
    return NextResponse.json({ error: "Git 连接不存在" }, { status: 400 })
  }
  if (!connection.enabled) {
    return NextResponse.json({ error: "该 Git 连接已停用" }, { status: 400 })
  }
  const creds = resolveCreds(connection)
  if (!creds) {
    return NextResponse.json({ error: "Git 连接凭据解密失败" }, { status: 400 })
  }
  // 凭据有效性：平台 API 验（ls-remote 对公开仓库用错误 token 也会成功，不能单独依赖它）
  const apiCheck = await verifyApiCredentials(connection.platform, connection.apiBaseUrl, creds)
  if (!apiCheck.ok && apiCheck.fatal) {
    return NextResponse.json({ error: `凭据验证失败: ${apiCheck.message}` }, { status: 400 })
  }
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
      gitConnectionId: connection.id,
      platform: connection.platform,
      apiBaseUrl: connection.apiBaseUrl,
      defaultBranch: parsedDefault.value,
      webhookSecret: makeWebhookSecret(),
      llmConfigId: data.llmConfigId ?? null,
      status: "active",
      localPath: null,
      createdAt: nowIso(),
    })
    .run()
  const projectId = Number(inserted.lastInsertRowid)

  const localPath = path.join(getReposDir(), slug)
  const clone = await cloneProject(data.gitUrl, {
    usernameEnc: connection.usernameEnc,
    passwordEnc: connection.passwordEnc,
  }, localPath)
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
