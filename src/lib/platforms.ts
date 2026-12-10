import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { projects } from "@/db/schema"
import { getConnection, resolveCreds, type GitConnectionRow } from "@/lib/git-connections"

export type HookRegistration = {
  ok: boolean
  platformHookId?: number
  message: string
}

/**
 * webhook 注册 / 注销所需的全部信息。
 *
 * 平台与 API 地址取自**项目自己的副本**（projects.platform / projects.api_base_url），
 * 凭据取自**关联的 Git 连接**。
 *
 * 为什么平台不用连接的：项目建好后连接可能被删（归档项目引用置 NULL），
 * 而历史审核记录仍要显示 commit 链接、入站 webhook 仍要验签——
 * 这些路径读的是项目自己的副本，不依赖连接是否还在。
 */
type ProjectRow = {
  id: number
  slug: string
  gitUrl: string
  platform: string
  apiBaseUrl: string | null
  webhookSecret: string | null
  webhookPlatformId: number | null
  gitConnectionId: number | null
}

export function extractOwnerRepo(gitUrl: string): { owner: string; repo: string } | null {
  const m = /[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(gitUrl)
  if (!m) return null
  return { owner: m[1], repo: m[2] }
}

/**
 * 平台 API 地址。
 *
 * 来源优先级：**项目自己的副本 → 连接的地址 → 从 git_url 推导**。
 *
 * 为什么项目副本优先：项目副本 = 该项目的 webhook **实际注册在哪个地址**。
 * 注销 webhook 必须打到当初注册的那个地址——打到别的地址会 DELETE 一个不存在的 hook，
 * 平台侧就残留一个持续投递的孤儿 hook。
 *
 * 连接被删除时（归档项目引用置 NULL）项目副本仍在，历史照常可用。
 */
function normalizeApiBase(project: ProjectRow, connection: GitConnectionRow | null): string | null {
  if (project.apiBaseUrl) return project.apiBaseUrl.replace(/\/+$/, "")
  if (connection?.apiBaseUrl) return connection.apiBaseUrl.replace(/\/+$/, "")
  const m = /^(https?:\/\/[^/]+)/.exec(project.gitUrl)
  return m ? m[1] : null
}

/**
 * API 鉴权用的 token —— 来自 Git 连接。
 *
 * 连接不存在（未绑定 / 已删除）或解密失败 → 无法调用平台 API。
 * 返回 null 时调用方应给出「未配置 HTTPS 凭据」的提示。
 */
function apiToken(connection: GitConnectionRow | null): string | null {
  if (!connection) return null
  const creds = resolveCreds(connection)
  return creds?.password ?? null
}

/** 取项目关联的连接；未绑定或已删除返回 null */
function connectionOf(project: ProjectRow): GitConnectionRow | null {
  if (!project.gitConnectionId) return null
  return getConnection(project.gitConnectionId)
}

function apiHeaders(platform: string, token: string): Record<string, string> {
  if (platform === "gitea") return { Authorization: `token ${token}` }
  if (platform === "gitlab") return { "PRIVATE-TOKEN": token }
  return { Authorization: `Bearer ${token}` } // github
}

function hookPayload(project: ProjectRow, callbackUrl: string): Record<string, unknown> {
  const url = `${callbackUrl}/${project.id}?secret=${project.webhookSecret}`
  if (project.platform === "gitea") {
    return {
      type: "gitea",
      config: { url, content_type: "json", secret: project.webhookSecret },
      events: ["push"],
      active: true,
    }
  }
  if (project.platform === "gitlab") {
    return { url, token: project.webhookSecret, push_events: true, enable_ssl_verification: false }
  }
  // github
  return {
    name: "web",
    config: { url, content_type: "json", secret: project.webhookSecret, insecure_ssl: "1" },
    events: ["push"],
    active: true,
  }
}

function hookApiPath(
  project: ProjectRow,
  connection: GitConnectionRow | null,
  hookId?: number,
): string | null {
  const base = normalizeApiBase(project, connection)
  const or = extractOwnerRepo(project.gitUrl)
  if (!base || !or) return null
  if (project.platform === "gitea") {
    const p = `${base}/api/v1/repos/${or.owner}/${or.repo}/hooks`
    return hookId ? `${p}/${hookId}` : p
  }
  if (project.platform === "gitlab") {
    const p = `${base}/api/v4/projects/${encodeURIComponent(`${or.owner}/${or.repo}`)}/hooks`
    return hookId ? `${p}/${hookId}` : p
  }
  // github：github.com 的 REST API 在 api.github.com 且无 /api/v3 前缀；
  // GPE（自托管）为 https://<host>/api/v3/...。apiBaseUrl 兼容两种填法。
  let ghBase = base
  try {
    const host = new URL(base).hostname
    if (host === "github.com" || host === "www.github.com" || host === "api.github.com") {
      ghBase = "https://api.github.com"
      const p = `${ghBase}/repos/${or.owner}/${or.repo}/hooks`
      return hookId ? `${p}/${hookId}` : p
    }
  } catch {
    return null
  }
  const cleanBase = ghBase.replace(/\/api\/v3$/, "")
  const p = `${cleanBase}/api/v3/repos/${or.owner}/${or.repo}/hooks`
  return hookId ? `${p}/${hookId}` : p
}

export async function registerWebhook(
  project: ProjectRow,
  callbackBase: string,
): Promise<HookRegistration> {
  if (!project.webhookSecret) return { ok: false, message: "项目缺少 webhook secret" }
  const connection = connectionOf(project)
  const token = apiToken(connection)
  if (!token) return { ok: false, message: "项目未绑定可用的 Git 连接，无法自动注册" }
  const path = hookApiPath(project, connection)
  if (!path) return { ok: false, message: "无法从仓库地址推断平台 API 路径" }
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...apiHeaders(project.platform, token) },
      body: JSON.stringify(hookPayload(project, callbackBase)),
      signal: AbortSignal.timeout(20000),
    })
    if (!res.ok) {
      const text = await res.text()
      return { ok: false, message: `平台返回 HTTP ${res.status}: ${text.slice(0, 200)}` }
    }
    const data = (await res.json()) as Record<string, unknown>
    const hookId = Number(data.id ?? 0) || undefined
    return { ok: true, platformHookId: hookId, message: "webhook 注册成功" }
  } catch (e) {
    return { ok: false, message: `注册请求失败: ${(e as Error).message}` }
  }
}

export async function unregisterWebhook(project: ProjectRow): Promise<HookRegistration> {
  if (!project.webhookPlatformId) {
    return { ok: true, message: "未注册过 webhook" }
  }
  const connection = connectionOf(project)
  const token = apiToken(connection)
  if (!token) return { ok: false, message: "项目未绑定可用的 Git 连接，无法注销 webhook" }
  const path = hookApiPath(project, connection, project.webhookPlatformId)
  if (!path) return { ok: false, message: "无法推断平台 API 路径" }
  try {
    const res = await fetch(path, {
      method: "DELETE",
      headers: apiHeaders(project.platform, token),
      signal: AbortSignal.timeout(20000),
    })
    if (!res.ok && res.status !== 404) {
      return { ok: false, message: `平台返回 HTTP ${res.status}` }
    }
    return { ok: true, message: "webhook 已注销" }
  } catch (e) {
    return { ok: false, message: `注销请求失败: ${(e as Error).message}` }
  }
}

export async function syncWebhookForProject(projectId: number): Promise<HookRegistration> {
  const db = getDb()
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) return { ok: false, message: "项目不存在" }

  // 注销旧 hook（如有）
  if (project.webhookPlatformId) {
    await unregisterWebhook(project)
  }
  const { getBaseUrl } = await import("@/lib/settings")
  const result = await registerWebhook(project, `${getBaseUrl()}/api/webhook`)
  if (result.ok && result.platformHookId) {
    db.update(projects)
      .set({ webhookPlatformId: result.platformHookId })
      .where(eq(projects.id, projectId))
      .run()
  } else if (result.ok) {
    db.update(projects).set({ webhookPlatformId: null }).where(eq(projects.id, projectId)).run()
  }
  return result
}
