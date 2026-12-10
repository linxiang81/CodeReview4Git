import { NextResponse } from "next/server"
import { z } from "zod"
import { getDb } from "@/db"
import { gitConnections } from "@/db/schema"
import { requireAdmin, AuthError, nowIso } from "@/lib/auth"
import { encryptSecret } from "@/lib/crypto"
import {
  getConnectionByName,
  hostOf,
  listConnections,
  previewPassword,
  resolveUsername,
  verifyApiCredentials,
} from "@/lib/git-connections"
import { testConnectionPlain } from "@/lib/git"

export async function GET() {
  try {
    await requireAdmin()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  const db = getDb()
  const rows = listConnections(db)
  return NextResponse.json({
    gitConnections: rows.map((r) => ({
      id: r.id,
      name: r.name,
      platform: r.platform,
      apiBaseUrl: r.apiBaseUrl,
      username: resolveUsername(r),
      // 凭据不回显，只给脱敏预览
      passwordPreview: previewPassword(r.passwordEnc),
      enabled: r.enabled,
      apiVerified: r.apiVerified,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      activeProjectCount: r.activeProjectCount,
      archivedProjectCount: r.archivedProjectCount,
    })),
  })
}

const createSchema = z.object({
  name: z.string().min(1).max(64),
  platform: z.enum(["gitea", "gitlab", "github"]),
  apiBaseUrl: z.string().url().max(256),
  username: z.string().max(128).optional().nullable(),
  password: z.string().min(1).max(512),
  /**
   * 验证用的仓库地址（不落库）。
   *
   * 为什么需要它：连接本身只有「平台 + API 地址 + 凭据」，
   * 没有具体仓库地址就无法执行 ls-remote。而凭据是否真的有效、
   * 是否真的能读到这个平台的仓库，只能靠一次真实的 ls-remote 验证。
   */
  verifyUrl: z.string().min(1).max(512),
  enabled: z.boolean().default(true),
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

  if (!/^https?:\/\/.+/.test(data.verifyUrl)) {
    return NextResponse.json(
      { error: "验证用仓库地址必须以 http(s):// 开头" },
      { status: 400 },
    )
  }

  // 验证用仓库必须与 API 地址同 host，否则验证的是另一个平台的凭据
  const apiHost = hostOf(data.apiBaseUrl)
  const verifyHost = hostOf(data.verifyUrl)
  if (!apiHost || !verifyHost) {
    return NextResponse.json(
      { error: "验证用仓库地址与平台 API 地址都无法解析出主机名" },
      { status: 400 },
    )
  }
  if (apiHost !== verifyHost) {
    const githubAliases = new Set(["github.com", "www.github.com", "api.github.com"])
    const bothGithub = githubAliases.has(apiHost) && githubAliases.has(verifyHost)
    if (!bothGithub) {
      return NextResponse.json(
        {
          error: `验证用仓库地址（${verifyHost}）与平台 API 地址（${apiHost}）不是同一个平台，请确认后重试`,
        },
        { status: 400 },
      )
    }
  }

  const db = getDb()
  if (getConnectionByName(data.name, db)) {
    return NextResponse.json({ error: `连接名称已存在: ${data.name}` }, { status: 409 })
  }

  // 先验证连通性：失败则不落任何数据。
  //
  // 两步的分工：
  // ① 平台 API 验**凭据**：ls-remote 对公开仓库用错误 token 也会成功（实测 exit 0），
  //    只靠它会把错误凭据放行。
  // ② ls-remote 验**仓库可达**：确认凭据对该仓库真的有读权限。
  //
  // ⚠️ API 验据不能作为**拒绝**条件：账号密码型凭据对平台 API 一律 401
  // （Gitea 的 token 头、GitLab 的 PRIVATE-TOKEN、GitHub 的 Bearer 都只认 token），
  // 但这类凭据能正常 clone。把 401 当拒绝会让「本来能用」的凭据建不了连接。
  // 故 401/403 降级为警告，只有「网络不可达 / 地址明显不对」才拒绝。
  const apiCheck = await verifyApiCredentials(data.platform, data.apiBaseUrl, {
    username: data.username ?? null,
    password: data.password,
  })
  if (!apiCheck.ok && apiCheck.fatal) {
    return NextResponse.json({ error: `凭据验证失败: ${apiCheck.message}` }, { status: 400 })
  }
  const test = await testConnectionPlain(data.verifyUrl, {
    username: data.username ?? null,
    password: data.password,
  })
  if (!test.ok) {
    return NextResponse.json({ error: `仓库验证失败: ${test.message}` }, { status: 400 })
  }

  const inserted = db
    .insert(gitConnections)
    .values({
      name: data.name,
      platform: data.platform,
      apiBaseUrl: data.apiBaseUrl.replace(/\/+$/, ""),
      usernameEnc: data.username ? encryptSecret(data.username) : null,
      passwordEnc: encryptSecret(data.password),
      enabled: data.enabled,
      // 平台 API 能否接受这份凭据：账号密码型凭据为 false（正常，克隆不受影响），
      // 列表页据此提示「webhook 需手工配置」。
      apiVerified: apiCheck.ok,
      createdAt: nowIso(),
    })
    .run()

  // API 验据失败但不致命（多半是账号密码型凭据）→ 保存成功，带一条警告提示
  const warning = apiCheck.ok ? null : apiCheck.message
  return NextResponse.json({ ok: true, id: Number(inserted.lastInsertRowid), warning })
}
