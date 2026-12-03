/** 审核范围 ref → git 平台 commit 浏览页链接。
 *
 * 链接来源优先级：
 * 1. http(s) 形式的 gitUrl：本身就是 web 地址（去 .git 后缀与内嵌凭据，保留端口 / 子路径 / 子分组）
 * 2. ssh 仓库：创建项目时填写的平台 API 地址（apiBaseUrl）作站点根，owner/repo 从 gitUrl 提取
 * 其余情况（本地路径、未填平台地址的 ssh 仓库、无法解析）返回 null，调用方渲染纯文本。
 */

/** 可作为 commit 链接锚点的 ref：十六进制对象 ID、≥7 位（git 默认短 SHA 长度）、非全 0（新分支首推哨兵） */
const COMMIT_REF_RE = /^[0-9a-f]{7,64}$/i

export function isLinkableCommitRef(ref: string | null | undefined): boolean {
  if (!ref) return false
  if (/^0+$/.test(ref)) return false
  return COMMIT_REF_RE.test(ref)
}

export type CommitLinkTarget = {
  platform: string
  /** 仓库 web 首页（无 .git 后缀、无凭据） */
  webBase: string
}

type ProjectLike = {
  gitUrl: string
  platform: string
  apiBaseUrl?: string | null
}

/** http(s) gitUrl → 仓库 web 首页；非 http(s) 返回 null */
function repoWebBaseFromHttpGitUrl(gitUrl: string): string | null {
  if (!/^https?:\/\//i.test(gitUrl)) return null
  let url: URL
  try {
    url = new URL(gitUrl)
  } catch {
    return null
  }
  const path = url.pathname.replace(/\/+$/, "").replace(/\.git$/i, "")
  // 末两段为 repo，其余并入 base：兼容子路径部署（/gitea/owner/repo）与子分组（group/sub/repo）
  const m = /^\/(.+)\/([^/]+)$/.exec(path)
  if (!m) return null
  // 用 protocol//host 重组，天然剔除 url 中的 user:pass@ 凭据——链接里绝不能带凭据
  return `${url.protocol}//${url.host}/${m[1]}/${m[2]}`
}

/** 平台 API 地址 → web 站点根。
 *  约定（与 platforms.ts hookApiPath 一致）：gitea / gitlab 填站点根（可含子路径）；
 *  github.com 云端填 api.github.com；GPE 自托管填 https://host/api/v3。
 *  防御性去掉 /api/vN 尾巴，避免用户照平台 API 前缀照抄时拼出错误链接。 */
function platformSiteRoot(apiBaseUrl: string, platform: string): string | null {
  let url: URL
  try {
    url = new URL(apiBaseUrl.trim())
  } catch {
    return null
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null
  if (
    platform === "github" &&
    (url.hostname === "github.com" ||
      url.hostname === "www.github.com" ||
      url.hostname === "api.github.com")
  ) {
    return "https://github.com"
  }
  const path = url.pathname
    .replace(/\/api\/v[134]\/?$/i, "")
    .replace(/\/+$/, "")
  return `${url.protocol}//${url.host}${path}`
}

/** 仓库路径清洗：去尾斜杠与 .git 后缀，至少 owner/repo 两段 */
function cleanRepoPath(path: string): string | null {
  const cleaned = path
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+/, "")
  const segs = cleaned.split("/").filter(Boolean)
  if (segs.length < 2) return null
  return segs.join("/")
}

/** ssh 形式 gitUrl → 仓库路径（owner/repo，可含子分组）；非 ssh 形式返回 null */
function repoPathFromSshGitUrl(gitUrl: string): string | null {
  // scp 形式：git@host:owner/repo.git（首个 @ 与冒号，host 不含斜杠）
  const scp = /^[^@/]+@[^:/]+:(.+)$/.exec(gitUrl.trim())
  if (scp) return cleanRepoPath(scp[1])
  // ssh:// 形式：ssh://git@host[:port]/owner/repo.git
  if (/^ssh:\/\//i.test(gitUrl)) {
    try {
      const url = new URL(gitUrl)
      return cleanRepoPath(url.pathname)
    } catch {
      return null
    }
  }
  return null
}

/** 从项目推导 commit 浏览页前提；两条来源都不可用时返回 null（调用方渲染纯文本） */
export function resolveCommitLinkTarget(project: ProjectLike): CommitLinkTarget | null {
  const httpBase = repoWebBaseFromHttpGitUrl(project.gitUrl)
  if (httpBase) return { platform: project.platform, webBase: httpBase }

  // ssh 仓库：apiBaseUrl 是创建项目时填写的平台地址，直接作站点根，不猜测 host
  if (project.apiBaseUrl) {
    const siteRoot = platformSiteRoot(project.apiBaseUrl, project.platform)
    const repoPath = repoPathFromSshGitUrl(project.gitUrl)
    if (siteRoot && repoPath) return { platform: project.platform, webBase: `${siteRoot}/${repoPath}` }
  }
  return null
}

/** commit 浏览页 URL；仓库无 web 入口（target=null，如本地路径）或 ref 不可链接（分支名 / 全 0 哨兵 / 太短）时返回 null */
export function commitBrowseUrl(
  target: CommitLinkTarget | null,
  ref: string | null | undefined,
): string | null {
  if (!target) return null
  if (!isLinkableCommitRef(ref)) return null
  // gitlab 需要 /-/commit/，gitea / github 均为 /commit/
  const seg = target.platform === "gitlab" ? "/-/commit/" : "/commit/"
  return `${target.webBase}${seg}${ref}`
}
