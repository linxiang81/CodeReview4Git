import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { gitConnections } from "@/db/schema"
import { requireAdmin, AuthError, nowIso } from "@/lib/auth"
import { decryptSecret, encryptSecret } from "@/lib/crypto"
import {
  activeProjectsOf,
  getConnection,
  getConnectionByName,
  hostOf,
  probeApiReachable,
  resolveCreds,
  verifyApiCredentials,
} from "@/lib/git-connections"
import { testConnectionPlain } from "@/lib/git"

async function guard() {
  try {
    await requireAdmin()
    return null
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
}

/** 路由参数 id → 正整数 id；非法时返回 400 而不是拿 NaN 去查库 */
function parseConnectionId(id: string): number | null {
  const n = Number(id)
  return Number.isInteger(n) && n > 0 ? n : null
}

const patchSchema = z.object({
  name: z.string().min(1).max(64).optional(),
  /**
   * 平台 API 地址（可改）。
   *
   * 为什么允许改：地址填错时（子路径部署尤其容易错）需要能修正，
   * 而「项目副本」在连接模型下是只读的——若这里也锁死就没有任何补救路径。
   * 改动只影响该连接自己，不回写已有项目的副本。
   */
  apiBaseUrl: z.string().url().max(256).optional(),
  username: z.string().max(128).optional().nullable(),
  password: z.string().min(1).max(512).optional(),
  /**
   * 验证用仓库地址（不落库）。
   * 改了密码时必填——凭据必须验证通过才允许保存。
   */
  verifyUrl: z.string().min(1).max(512).optional(),
  enabled: z.boolean().optional(),
})

export async function PATCH(request: Request, ctx: RouteContext<"/api/git-connections/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const connectionId = parseConnectionId(id)
  if (connectionId === null) {
    return NextResponse.json({ error: "连接 ID 无效" }, { status: 400 })
  }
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
  const data = parsed.data

  // 平台不可改：它是连接身份的一部分（决定 webhook 格式与签名方式），
  // 改了会让已建项目与连接错位。明确报错而不是静默忽略。
  const raw = body as Record<string, unknown>
  if (raw.platform !== undefined) {
    return NextResponse.json({ error: "平台创建后不可修改" }, { status: 400 })
  }

  const db = getDb()
  const existing = getConnection(connectionId, db)
  if (!existing) {
    return NextResponse.json({ error: "连接不存在" }, { status: 404 })
  }

  if (data.name !== undefined && data.name !== existing.name) {
    if (getConnectionByName(data.name, db)) {
      return NextResponse.json({ error: `连接名称已存在: ${data.name}` }, { status: 409 })
    }
  }

  const updates: Partial<typeof gitConnections.$inferInsert> = {}
  if (data.name !== undefined) updates.name = data.name
  if (data.enabled !== undefined) updates.enabled = data.enabled
  if (data.username !== undefined) {
    updates.usernameEnc = data.username ? encryptSecret(data.username) : null
  }

  // 改 API 地址：必须独立校验。
  // 不校验的话，一次编辑就能改坏所有引用项目的 webhook 注册路径，且没有任何提示。
  const apiBaseUrlChanged =
    data.apiBaseUrl !== undefined && data.apiBaseUrl.replace(/\/+$/, "") !== existing.apiBaseUrl
  if (apiBaseUrlChanged) {
    const newApiBaseUrl = data.apiBaseUrl!.replace(/\/+$/, "")
    // 地址必须与验证用仓库同 host（否则验的是另一个平台）
    if (data.verifyUrl) {
      const hostError = checkSameHost(data.verifyUrl, newApiBaseUrl)
      if (hostError) {
        return NextResponse.json({ error: hostError }, { status: 400 })
      }
    }
    // 用已存凭据探活新地址：地址填错（如端口写反、子路径写漏）会让 webhook 注册静默失败
    const existingCreds = resolveCreds(existing)
    if (existingCreds) {
      const probe = await verifyApiCredentials(existing.platform, newApiBaseUrl, existingCreds)
      // 只在「地址本身不对」时拒绝；凭据不是 token（401）不阻断——
      // 那种凭据本来就能 clone，改地址不该被它挡住。
      if (!probe.ok && probe.fatal) {
        return NextResponse.json(
          { error: `新地址验证失败: ${probe.message}` },
          { status: 400 },
        )
      }
    } else {
      // 凭据解密失败（多半是 CRED_MASTER_KEY 换过）：仍然要校验地址本身，
      // 否则「改地址必须独立校验」在这个子路径上等于没有——地址直接落库无任何校验。
      const probe = await probeApiReachable(existing.platform, newApiBaseUrl)
      if (!probe.ok) {
        return NextResponse.json(
          { error: `新地址验证失败: ${probe.message}` },
          { status: 400 },
        )
      }
    }
    updates.apiBaseUrl = newApiBaseUrl
  }

  // 改密码 → 必须验证通过才落库
  if (data.password !== undefined) {
    if (!data.verifyUrl) {
      return NextResponse.json(
        { error: "修改凭据时必须提供验证用仓库地址" },
        { status: 400 },
      )
    }
    if (!/^https?:\/\/.+/.test(data.verifyUrl)) {
      return NextResponse.json(
        { error: "验证用仓库地址必须以 http(s):// 开头" },
        { status: 400 },
      )
    }
    // 验证用仓库必须与连接的 API 地址同 host：否则验证通过的是另一个平台的凭据，
    // 而保存下来的是这个平台的 API 地址——用户会以为凭据没问题，直到 webhook 注册失败。
    // 改 API 地址时按新地址比对。
    const hostError = checkSameHost(data.verifyUrl, data.apiBaseUrl ?? existing.apiBaseUrl)
    if (hostError) {
      return NextResponse.json({ error: hostError }, { status: 400 })
    }
    // 用户名：显式传 null = 清空；不传 = 沿用已存的。
    // 用 ?? 判断会把「显式清空」误当成「不提供」，导致验证用旧用户名、
    // 落库却是空用户名——验证通过但凭据与验证时不是一回事。
    const username = data.username === undefined ? resolveUsernamePlain(existing) : data.username
    // 与新建一致：先验凭据（平台 API），再验仓库可达（ls-remote）。
    // 顺序不能反——公开仓库用错误 token 也能 ls-remote 成功。
    const apiCheck = await verifyApiCredentials(
      existing.platform,
      data.apiBaseUrl ?? existing.apiBaseUrl,
      { username, password: data.password },
    )
    if (!apiCheck.ok && apiCheck.fatal) {
      return NextResponse.json({ error: `凭据验证失败: ${apiCheck.message}` }, { status: 400 })
    }
    const test = await testConnectionPlain(data.verifyUrl, {
      username,
      password: data.password,
    })
    if (!test.ok) {
      return NextResponse.json({ error: `仓库验证失败: ${test.message}` }, { status: 400 })
    }
    updates.passwordEnc = encryptSecret(data.password)
    updates.apiVerified = apiCheck.ok
  }

  if (Object.keys(updates).length > 0) {
    updates.updatedAt = nowIso()
    db.update(gitConnections).set(updates).where(eq(gitConnections.id, connectionId)).run()
  }

  // 改地址时说明对已有项目的影响：项目保存的是自己的副本，**不会回写**，
  // 所以它们仍用旧地址注册 webhook。不提示的话用户会以为「改了地址就生效」。
  let affected: { id: number; name: string }[] = []
  if (apiBaseUrlChanged) {
    affected = activeProjectsOf(connectionId, db)
  }
  return NextResponse.json({
    ok: true,
    apiBaseUrlChanged,
    affectedProjects: affected.map((p) => p.name),
    affectedProjectCount: affected.length,
  })
}

/**
 * 校验「验证用仓库地址」与「平台 API 地址」是否同 host。
 *
 * 不同 host 说明验证测的是另一个平台——凭据再对也没意义。
 * GitHub 云端是已知例外：API 地址填 api.github.com，仓库在 github.com，
 * 两者域名不同但确实是同一个平台，故放行。
 *
 * 返回错误文案；通过则返回 null。
 */
function checkSameHost(verifyUrl: string, apiBaseUrl: string): string | null {
  const verifyHost = hostOf(verifyUrl)
  const apiHost = hostOf(apiBaseUrl)
  if (!verifyHost || !apiHost) {
    return "验证用仓库地址与平台 API 地址都无法解析出主机名"
  }
  if (verifyHost === apiHost) return null
  const githubAliases = new Set(["github.com", "www.github.com", "api.github.com"])
  if (githubAliases.has(verifyHost) && githubAliases.has(apiHost)) return null
  return `验证用仓库地址（${verifyHost}）与平台 API 地址（${apiHost}）不是同一个平台，请确认后重试`
}

/**
 * 已存连接的用户名（解密失败返回 null）。
 *
 * ⚠️ 不能走 resolveCreds：那个函数会一并解密 passwordEnc，
 * 而这里只需要用户名——用空 passwordEnc 去试解密必然失败，
 * 会把「用户名取不到」误报成「整条连接的凭据都坏了」。
 */
function resolveUsernamePlain(row: { usernameEnc: string | null }): string | null {
  if (!row.usernameEnc) return null
  try {
    return decryptSecret(row.usernameEnc)
  } catch {
    return null
  }
}

export async function DELETE(request: Request, ctx: RouteContext<"/api/git-connections/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const connectionId = parseConnectionId(id)
  if (connectionId === null) {
    return NextResponse.json({ error: "连接 ID 无效" }, { status: 400 })
  }
  const db = getDb()
  const existing = getConnection(connectionId, db)
  if (!existing) {
    return NextResponse.json({ error: "连接不存在" }, { status: 404 })
  }

  // 有 active 项目引用时拦下：凭据是运行期刚需，
  // 静默让一批项目集体失败是最糟的体验。要删就先逐个解绑（归档项目）。
  const active = activeProjectsOf(connectionId, db)
  if (active.length > 0) {
    return NextResponse.json(
      {
        error: `该连接仍被 ${active.length} 个项目使用，请先归档这些项目`,
        projects: active.map((p) => p.name),
      },
      { status: 409 },
    )
  }

  // 归档项目的引用由外键 ON DELETE SET NULL 自动置空
  db.delete(gitConnections).where(eq(gitConnections.id, connectionId)).run()
  return NextResponse.json({ ok: true })
}
