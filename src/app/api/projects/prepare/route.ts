import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { projects } from "@/db/schema"
import { requireAdmin, AuthError, nowIso } from "@/lib/auth"
import { makeWebhookSecret, testConnectionPlain } from "@/lib/git"
import { getConnection, resolveCreds, verifyApiCredentials } from "@/lib/git-connections"
import { slugify } from "@/lib/slug"
import { parseOptionalBranchName } from "@/lib/manual-review-schema"

// 创建弹窗第 1 步：测试连接 → 通过即预创建项目行并注册 webhook（克隆在最终确认时执行）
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
  const schema = z.object({
    name: z.string().min(1).max(64),
    gitUrl: z.string().min(1).max(512),
    gitConnectionId: z.number().int().positive(),
    defaultBranch: z.string().optional().nullable(),
  })
  const parsed = schema.safeParse(body)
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
  const defaultBranch = parsedDefault.value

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

  // 先测连通性：失败则不落任何数据。
  // 平台 API 验凭据 + ls-remote 验仓库可达，两步都做。
  const apiCheck = await verifyApiCredentials(connection.platform, connection.apiBaseUrl, creds)
  if (!apiCheck.ok && apiCheck.fatal) {
    return NextResponse.json({ ok: false, message: `凭据验证失败: ${apiCheck.message}` }, { status: 400 })
  }
  const test = await testConnectionPlain(data.gitUrl, {
    username: creds.username,
    password: creds.password,
  })
  if (!test.ok) {
    return NextResponse.json({ ok: false, message: `连接失败: ${test.message}` }, { status: 400 })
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
      defaultBranch,
      webhookSecret: makeWebhookSecret(),
      llmConfigId: null,
      status: "active",
      localPath: null,
      createdAt: nowIso(),
    })
    .run()
  const projectId = Number(inserted.lastInsertRowid)

  // 注册 webhook（失败不阻断创建，第 2 步可手动重注册）
  let webhookWarning: string | null = null
  try {
    const { syncWebhookForProject } = await import("@/lib/platforms")
    const hookResult = await syncWebhookForProject(projectId)
    if (!hookResult.ok) {
      webhookWarning = `webhook 注册失败（可稍后重注册）: ${hookResult.message}`
    }
  } catch (e) {
    webhookWarning = `webhook 注册异常: ${(e as Error).message}`
  }
  return NextResponse.json({ ok: true, projectId, slug, webhookWarning })
}
