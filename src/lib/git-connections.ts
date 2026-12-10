import { and, asc, eq, isNull, sql } from "drizzle-orm"
import { getDb, type Db } from "@/db"
import { gitConnections, projects } from "@/db/schema"
import { decryptSecret } from "@/lib/crypto"

export type GitConnectionRow = typeof gitConnections.$inferSelect

/** 平台的 API 鉴权头 —— 与 platforms.ts 的 webhook 鉴权保持一致 */
export type GitPlatform = "gitea" | "gitlab" | "github"

/** 已解密的、可直接用于 git / API 的凭据 */
export type ResolvedGitCreds = {
  username: string | null
  password: string
}

/**
 * 列表用：全部连接 + active / archived 项目引用数。
 *
 * 引用数只查本页还是全量？全量——连接数量少（个位数到几十），
 * 全量统计的成本远低于让用户「删到一半被 409 拦下」。
 */
export type GitConnectionWithCounts = GitConnectionRow & {
  activeProjectCount: number
  archivedProjectCount: number
}

export function listConnections(db: Db = getDb()): GitConnectionWithCounts[] {
  const rows = db.select().from(gitConnections).orderBy(asc(gitConnections.id)).all()
  if (rows.length === 0) return []
  const counts = db
    .select({
      connectionId: projects.gitConnectionId,
      activeCount: sql<number>`sum(case when ${projects.deletedAt} is null then 1 else 0 end)`,
      archivedCount: sql<number>`sum(case when ${projects.deletedAt} is not null then 1 else 0 end)`,
    })
    .from(projects)
    .where(sql`${projects.gitConnectionId} is not null`)
    .groupBy(projects.gitConnectionId)
    .all()
  const byId = new Map(counts.map((c) => [c.connectionId, c]))
  return rows.map((r) => {
    const c = byId.get(r.id)
    return {
      ...r,
      activeProjectCount: Number(c?.activeCount ?? 0),
      archivedProjectCount: Number(c?.archivedCount ?? 0),
    }
  })
}

export function getConnection(id: number, db: Db = getDb()): GitConnectionRow | null {
  return db.select().from(gitConnections).where(eq(gitConnections.id, id)).get() ?? null
}

export function getConnectionByName(name: string, db: Db = getDb()): GitConnectionRow | null {
  return db.select().from(gitConnections).where(eq(gitConnections.name, name)).get() ?? null
}

/** 解密失败返回 null（不抛错，避免单条坏数据阻断整批处理） */
export function resolveCreds(row: GitConnectionRow): ResolvedGitCreds | null {
  let password: string
  try {
    password = decryptSecret(row.passwordEnc)
  } catch {
    return null
  }
  let username: string | null = null
  if (row.usernameEnc) {
    try {
      username = decryptSecret(row.usernameEnc)
    } catch {
      return null
    }
  }
  return { username, password }
}

/**
 * 凭据脱敏预览：只给尾部 6 位。
 *
 * 与 notification-configs 的做法一致——完整凭据永不回显，
 * 但尾部几位足以让用户确认「存的是哪个 token」。
 */
export function previewPassword(enc: string): string {
  try {
    const plain = decryptSecret(enc)
    if (!plain) return "(空)"
    if (plain.length <= 6) return "•".repeat(plain.length)
    return "•".repeat(8) + plain.slice(-6)
  } catch {
    return "(解密失败)"
  }
}

/** 明文用户名（用户名不是机密，直接回显） */
export function resolveUsername(row: GitConnectionRow): string | null {
  if (!row.usernameEnc) return null
  try {
    return decryptSecret(row.usernameEnc)
  } catch {
    return null
  }
}

/**
 * 平台 API 的「当前用户」端点——用来验证凭据本身是否有效。
 *
 * 为什么必须有这一步：**光靠 ls-remote 验证不了凭据**。
 * 公开仓库用错误 token 甚至无凭据都能 ls-remote 成功（实测 Gitea 公开仓库
 * 返回 exit 0），所以只看 ls-remote 会把错误凭据当成有效放行。
 * 而 API 端点会老老实实返回 401。
 *
 * 端点约定（与 platforms.ts 的 hookApiPath 一致）：
 * - gitea:  {base}/api/v1/user
 * - gitlab: {base}/api/v4/user
 * - github: api.github.com 用 {base}/user；GPE 自托管用 {base without /api/v3}/api/v3/user
 */
function userApiPath(platform: string, apiBaseUrl: string): string | null {
  const base = apiBaseUrl.replace(/\/+$/, "")
  if (!base) return null
  if (platform === "gitea") return `${base}/api/v1/user`
  if (platform === "gitlab") return `${base}/api/v4/user`
  // github
  try {
    const host = new URL(base).hostname
    if (host === "github.com" || host === "www.github.com" || host === "api.github.com") {
      return "https://api.github.com/user"
    }
  } catch {
    return null
  }
  const cleanBase = base.replace(/\/api\/v3$/, "")
  return `${cleanBase}/api/v3/user`
}

function platformApiHeaders(platform: string, token: string): Record<string, string> {
  if (platform === "gitea") return { Authorization: `token ${token}` }
  if (platform === "gitlab") return { "PRIVATE-TOKEN": token }
  return { Authorization: `Bearer ${token}` } // github
}

/**
 * 探测平台 API 地址是否可达（不带凭据）。
 *
 * 用途：凭据解密失败时仍能校验「地址本身对不对」——
 * 无凭据请求会返回 401（说明地址可达、只是没给凭据），
 * 而地址错 / 网络不通会是 fetch 失败或 404。
 */
export async function probeApiReachable(
  platform: string,
  apiBaseUrl: string,
): Promise<{ ok: boolean; message: string }> {
  const path = userApiPath(platform, apiBaseUrl)
  if (!path) return { ok: false, message: "平台 API 地址无法解析" }
  try {
    const res = await fetch(path, {
      signal: AbortSignal.timeout(15000),
      redirect: "manual",
    })
    // 401/403 = 地址可达（只是没带凭据）→ 地址本身没问题
    if (res.status === 401 || res.status === 403) {
      return { ok: true, message: "平台 API 地址可达" }
    }
    if (res.status >= 500) {
      return { ok: false, message: `平台返回 HTTP ${res.status}` }
    }
    // 200 也算可达（某些部署允许匿名读 user 端点）
    return { ok: true, message: "平台 API 地址可达" }
  } catch (e) {
    return { ok: false, message: `无法访问平台 API：${(e as Error).message}` }
  }
}

/**
 * 用平台 API 验证凭据。
 *
 * 返回 ok=false 时 message 是可直接展示给用户的说明。
 *
 * `fatal` 区分「必须拒绝」与「只提示」：
 * - fatal=false：401/403 —— 账号密码型凭据对平台 API 本来就一律 401
 *   （Gitea 的 token 头 / GitLab 的 PRIVATE-TOKEN / GitHub 的 Bearer 都只认 token），
 *   但这类凭据能正常 clone。把它当拒绝会让本来能用的凭据建不了连接。
 * - fatal=true：地址不对 / 网络不可达 —— 这类问题确实会让连接不可用。
 */
export async function verifyApiCredentials(
  platform: string,
  apiBaseUrl: string,
  creds: ResolvedGitCreds,
): Promise<{ ok: boolean; message: string; fatal: boolean }> {
  const path = userApiPath(platform, apiBaseUrl)
  if (!path) {
    return { ok: false, message: "平台 API 地址无法解析", fatal: true }
  }
  try {
    const res = await fetch(path, {
      headers: platformApiHeaders(platform, creds.password),
      signal: AbortSignal.timeout(15000),
    })
    if (res.ok) return { ok: true, message: "凭据有效", fatal: false }
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        message: `平台返回 HTTP ${res.status}：凭据不是 Access Token（或权限不足），无法用于平台 API（webhook 自动注册会受影响，但克隆不受影响）`,
        fatal: false,
      }
    }
    // 4xx/5xx 其它状态：地址多半不对，属于必须拒绝
    return { ok: false, message: `平台返回 HTTP ${res.status}`, fatal: true }
  } catch (e) {
    return { ok: false, message: `无法访问平台 API：${(e as Error).message}`, fatal: true }
  }
}

/**
 * URL 的 host（含非默认端口），用于「仓库地址 → 连接」匹配。
 *
 * 关键点：
 * - 必须剥掉 userinfo（https://user:pw@host/... 的 host 是 host，不是 user:pw@host）
 * - 端口参与比较（同一台机器上的两个实例：http://h:3033 与 http://h:8080）
 * - 非法 URL 返回 null（不抛错）
 */
export function hostOf(url: string): string | null {
  try {
    const u = new URL(url)
    // URL 解析会把 userinfo 放进 username/password，host 里已不含凭据
    return u.host.toLowerCase()
  } catch {
    return null
  }
}

/**
 * 找出 host 与仓库地址匹配的连接 id 列表。
 *
 * 匹配键 = 连接的 api_base_url 的 host:port。
 * 返回 0 个（无匹配）或多个（同 host 多条连接）时，调用方不应自动选择。
 */
export function matchingConnectionIds(
  gitUrl: string,
  rows: { id: number; apiBaseUrl: string }[],
): number[] {
  const host = hostOf(gitUrl)
  if (!host) return []
  const out: number[] = []
  for (const r of rows) {
    const h = hostOf(r.apiBaseUrl)
    if (h && h === host) out.push(r.id)
  }
  return out
}

/** 引用了该连接的 active 项目（未归档） */
export function activeProjectsOf(connectionId: number, db: Db = getDb()) {
  return db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.gitConnectionId, connectionId), isNull(projects.deletedAt)))
    .all()
}

/** 引用了该连接的归档项目 */
export function archivedProjectsOf(connectionId: number, db: Db = getDb()) {
  return db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(and(eq(projects.gitConnectionId, connectionId), sql`${projects.deletedAt} is not null`))
    .all()
}

/**
 * 项目 → 连接 的凭据解析结果。
 *
 * 区分三种失败，因为它们的排查方向完全不同：
 * - `unbound`：项目没绑定连接，或连接已被删除 → 配置问题
 * - `decrypt_failed`：连接在，但凭据解不开（多半是 CRED_MASTER_KEY 换过）→ 环境问题
 * - `ok`：正常
 */
export type ProjectCredsResult =
  | { status: "ok"; creds: ResolvedGitCreds; connection: GitConnectionRow }
  | { status: "unbound"; reason: string }
  | { status: "decrypt_failed"; reason: string }

/**
 * 项目 → 连接 的凭据解析。
 *
 * 不要把「未绑定」和「解密失败」合并成同一个 null：
 * 前者要重新选连接，后者要查 CRED_MASTER_KEY，混在一起会让排查走错方向。
 */
export function resolveProjectCreds(
  project: { gitConnectionId: number | null },
  db: Db = getDb(),
): ProjectCredsResult {
  if (!project.gitConnectionId) {
    return { status: "unbound", reason: "项目未绑定 Git 连接" }
  }
  const conn = getConnection(project.gitConnectionId, db)
  if (!conn) {
    return { status: "unbound", reason: "项目绑定的 Git 连接已被删除" }
  }
  const creds = resolveCreds(conn)
  if (!creds) {
    return {
      status: "decrypt_failed",
      reason: "Git 连接凭据解密失败（可能是 CRED_MASTER_KEY 已更换）",
    }
  }
  return { status: "ok", creds, connection: conn }
}
