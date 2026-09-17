import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { projects } from "@/db/schema"
import { decryptSecret } from "@/lib/crypto"

export type HookRegistration = {
  ok: boolean
  platformHookId?: number
  message: string
}

type ProjectRow = {
  id: number
  slug: string
  gitUrl: string
  platform: string
  apiBaseUrl: string | null
  webhookSecret: string | null
  passwordEnc: string | null
  usernameEnc: string | null
  webhookPlatformId: number | null
}

export function extractOwnerRepo(gitUrl: string): { owner: string; repo: string } | null {
  const m = /[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(gitUrl)
  if (!m) return null
  return { owner: m[1], repo: m[2] }
}

function normalizeApiBase(project: ProjectRow): string | null {
  if (project.apiBaseUrl) return project.apiBaseUrl.replace(/\/+$/, "")
  const m = /^(https?:\/\/[^/]+)/.exec(project.gitUrl)
  return m ? m[1] : null
}

function apiToken(project: ProjectRow): string | null {
  if (!project.passwordEnc) return null
  try {
    return decryptSecret(project.passwordEnc)
  } catch {
    return null
  }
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

function hookApiPath(project: ProjectRow, hookId?: number): string | null {
  const base = normalizeApiBase(project)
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
  const token = apiToken(project)
  if (!token) return { ok: false, message: "项目未配置 HTTPS 凭据（token），无法自动注册" }
  const path = hookApiPath(project)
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
  const token = apiToken(project)
  if (!token) return { ok: false, message: "项目未配置凭据，无法注销 webhook" }
  const path = hookApiPath(project, project.webhookPlatformId)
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
