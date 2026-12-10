import { describe, expect, it } from "vitest"
import { commitBrowseUrl, isLinkableCommitRef, resolveCommitLinkTarget } from "./commit-links"

const sha = "0123456789abcdef0123456789abcdef01234567"

describe("isLinkableCommitRef", () => {
  it("完整 / 略短 SHA 可链接", () => {
    expect(isLinkableCommitRef(sha)).toBe(true)
    expect(isLinkableCommitRef(sha.slice(0, 12))).toBe(true)
    expect(isLinkableCommitRef(sha.slice(0, 8))).toBe(true)
    expect(isLinkableCommitRef(sha.toUpperCase())).toBe(true)
  })

  it("全 0 哨兵、短 id、分支名、null 不可链接", () => {
    expect(isLinkableCommitRef("0".repeat(40))).toBe(false) // 新分支首推
    expect(isLinkableCommitRef("0".repeat(7))).toBe(false)
    expect(isLinkableCommitRef(sha.slice(0, 6))).toBe(false)
    expect(isLinkableCommitRef("main")).toBe(false)
    expect(isLinkableCommitRef(null)).toBe(false)
    expect(isLinkableCommitRef(undefined)).toBe(false)
  })
})

describe("resolveCommitLinkTarget — http(s) gitUrl 推导 web 首页", () => {
  it("https 仓库地址推导 web 首页并去 .git / 凭据", () => {
    expect(resolveCommitLinkTarget({ gitUrl: "https://git.example.com/owner/repo.git", platform: "gitea" }))
      .toEqual({ platform: "gitea", webBase: "https://git.example.com/owner/repo" })
    expect(resolveCommitLinkTarget({ gitUrl: "https://user:pass@git.example.com/owner/repo", platform: "gitea" }))
      .toEqual({ platform: "gitea", webBase: "https://git.example.com/owner/repo" })
  })

  it("子路径部署与子分组仓库保留前缀", () => {
    expect(resolveCommitLinkTarget({ gitUrl: "https://example.com/gitea/team/repo.git", platform: "gitea" }))
      .toEqual({ platform: "gitea", webBase: "https://example.com/gitea/team/repo" })
    expect(resolveCommitLinkTarget({ gitUrl: "https://gitlab.com/group/sub/repo.git", platform: "gitlab" }))
      .toEqual({ platform: "gitlab", webBase: "https://gitlab.com/group/sub/repo" })
  })

  it("端口保留", () => {
    expect(resolveCommitLinkTarget({ gitUrl: "http://192.0.2.243:8833/team/repo.git", platform: "gitlab" }))
      .toEqual({ platform: "gitlab", webBase: "http://192.0.2.243:8833/team/repo" })
  })

  it("本地路径 / 缺 owner / 非 http(s) 地址返回 null", () => {
    expect(resolveCommitLinkTarget({ gitUrl: "/srv/git/repo.git", platform: "gitea" })).toBeNull()
    expect(resolveCommitLinkTarget({ gitUrl: "C:\\repos\\x", platform: "gitea" })).toBeNull()
    expect(resolveCommitLinkTarget({ gitUrl: "https://git.example.com/repo.git", platform: "gitea" })).toBeNull() // 缺 owner
    expect(resolveCommitLinkTarget({ gitUrl: "https://git.example.com/", platform: "gitea" })).toBeNull()
    // SSH 支持已移除：ssh 地址不再能推导出浏览页
    expect(resolveCommitLinkTarget({ gitUrl: "git@git.example.com:owner/repo.git", platform: "gitea" })).toBeNull()
  })
})

describe("commitBrowseUrl", () => {
  it("gitlab 用 /-/commit/，gitea / github 用 /commit/", () => {
    const gitlab = resolveCommitLinkTarget({ gitUrl: "https://gitlab.com/group/repo.git", platform: "gitlab" })
    expect(commitBrowseUrl(gitlab, sha)).toBe(`https://gitlab.com/group/repo/-/commit/${sha}`)

    const gitea = resolveCommitLinkTarget({ gitUrl: "https://git.example.com/owner/repo.git", platform: "gitea" })
    expect(commitBrowseUrl(gitea, sha)).toBe(`https://git.example.com/owner/repo/commit/${sha}`)

    const github = resolveCommitLinkTarget({ gitUrl: "https://github.com/o/r.git", platform: "github" })
    expect(commitBrowseUrl(github, sha)).toBe(`https://github.com/o/r/commit/${sha}`)
  })

  it("无可链接目标或不可链接 ref 时返回 null", () => {
    expect(commitBrowseUrl(null, sha)).toBeNull()
    expect(commitBrowseUrl(resolveCommitLinkTarget({ gitUrl: "https://g.com/o/r.git", platform: "gitea" }), "main")).toBeNull()
    expect(commitBrowseUrl(resolveCommitLinkTarget({ gitUrl: "https://g.com/o/r.git", platform: "gitea" }), "0".repeat(40))).toBeNull()
  })
})
