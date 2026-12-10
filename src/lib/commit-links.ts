/** 审核范围 ref → git 平台 commit 浏览页链接。
 *
 * 链接来源：http(s) 形式的 gitUrl 本身就是 web 地址
 * （去 .git 后缀与内嵌凭据，保留端口 / 子路径 / 子分组）。
 *
 * 其它情况（本地路径、无法解析、非 http(s) 地址）返回 null，调用方渲染纯文本。
 *
 * 注：SSH 支持已移除，因此不再有「用 apiBaseUrl 反推站点根」的回退分支。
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

/** 从项目推导 commit 浏览页前提；gitUrl 不是可解析的 web 地址时返回 null */
export function resolveCommitLinkTarget(project: ProjectLike): CommitLinkTarget | null {
  const httpBase = repoWebBaseFromHttpGitUrl(project.gitUrl)
  if (httpBase) return { platform: project.platform, webBase: httpBase }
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
