import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { projects } from "@/db/schema"
import { requireAdmin, AuthError, nowIso } from "@/lib/auth"
import { encryptSecret } from "@/lib/crypto"
import { testConnectionPlain, makeWebhookSecret } from "@/lib/git"
import { slugify } from "@/lib/slug"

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
    authType: z.enum(["https", "ssh"]),
    username: z.string().optional().nullable(),
    password: z.string().optional().nullable(),
    sshKey: z.string().optional().nullable(),
    platform: z.enum(["gitea", "gitlab", "github"]),
    apiBaseUrl: z.string().max(256).optional().nullable(),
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
  if (data.authType === "https" && !/^https?:\/\/.+/.test(data.gitUrl)) {
    return NextResponse.json({ error: "HTTPS 认证的仓库地址必须以 http(s):// 开头" }, { status: 400 })
  }
  if (data.authType === "ssh" && !/^(ssh:\/\/.+|[^@\s]+@[^:\s]+:.+)$/.test(data.gitUrl)) {
    return NextResponse.json({ error: "SSH 仓库地址需为 git@host:path 或 ssh://URL 形式" }, { status: 400 })
  }
  if (data.authType === "https" && !data.password) {
    return NextResponse.json({ error: "HTTPS 认证需要填写密码或 token" }, { status: 400 })
  }
  if (data.authType === "ssh" && !data.sshKey) {
    return NextResponse.json({ error: "SSH 认证需要填写私钥" }, { status: 400 })
  }

  // 先测连通性：失败则不落任何数据
  const test = await testConnectionPlain(data.gitUrl, {
    authType: data.authType,
    username: data.username ?? null,
    password: data.password ?? null,
    sshKey: data.sshKey ?? null,
  })
  if (!test.ok) {
    return NextResponse.json({ ok: false, message: `连接失败: ${test.message}` }, { status: 400 })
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
