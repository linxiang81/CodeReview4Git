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

describe("resolveCommitLinkTarget — http(s) gitUrl 优先", () => {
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

  it("http(s) gitUrl 存在时优先于平台地址", () => {
    expect(resolveCommitLinkTarget({
      gitUrl: "https://git.example.com/owner/repo.git",
      platform: "gitea",
      apiBaseUrl: "http://other.example.com",
    })).toEqual({ platform: "gitea", webBase: "https://git.example.com/owner/repo" })
  })

  it("本地路径 / 缺 owner / 无平台地址的 ssh 返回 null", () => {
    expect(resolveCommitLinkTarget({ gitUrl: "/srv/git/repo.git", platform: "gitea" })).toBeNull()
    expect(resolveCommitLinkTarget({ gitUrl: "C:\\repos\\x", platform: "gitea" })).toBeNull()
    expect(resolveCommitLinkTarget({ gitUrl: "https://git.example.com/repo.git", platform: "gitea" })).toBeNull() // 缺 owner
    expect(resolveCommitLinkTarget({ gitUrl: "https://git.example.com/", platform: "gitea" })).toBeNull()
    expect(resolveCommitLinkTarget({ gitUrl: "git@git.example.com:owner/repo.git", platform: "gitea" })).toBeNull() // ssh 未填平台地址
  })
})

describe("resolveCommitLinkTarget — ssh 仓库回退平台地址（apiBaseUrl）", () => {
  it("scp 形式 + gitea 站点根", () => {
    expect(resolveCommitLinkTarget({
      gitUrl: "git@git.example.com:owner/repo.git",
      platform: "gitea",
      apiBaseUrl: "https://git.example.com",
    })).toEqual({ platform: "gitea", webBase: "https://git.example.com/owner/repo" })
  })

  it("ssh:// 形式（带端口）+ gitlab 子分组", () => {
    expect(resolveCommitLinkTarget({
      gitUrl: "ssh://git@git.example.com:2222/group/sub/repo.git",
      platform: "gitlab",
      apiBaseUrl: "https://git.example.com/",
    })).toEqual({ platform: "gitlab", webBase: "https://git.example.com/group/sub/repo" })
  })

  it("github.com 云端：api.github.com 映射到 github.com", () => {
    expect(resolveCommitLinkTarget({
      gitUrl: "git@github.com:owner/repo.git",
      platform: "github",
      apiBaseUrl: "https://api.github.com",
    })).toEqual({ platform: "github", webBase: "https://github.com/owner/repo" })
  })

  it("GPE 自托管：去掉 /api/v3 尾巴；gitea 子路径站点根保留", () => {
    expect(resolveCommitLinkTarget({
      gitUrl: "git@gh.example.com:owner/repo.git",
      platform: "github",
      apiBaseUrl: "https://gh.example.com/api/v3/",
    })).toEqual({ platform: "github", webBase: "https://gh.example.com/owner/repo" })
    expect(resolveCommitLinkTarget({
      gitUrl: "git@git.example.com:team/repo.git",
      platform: "gitea",
      apiBaseUrl: "http://git.example.com:3033/gitea",
    })).toEqual({ platform: "gitea", webBase: "http://git.example.com:3033/gitea/team/repo" })
  })

  it("平台地址非 http(s) 或 ssh gitUrl 无 owner/repo 时返回 null", () => {
    expect(resolveCommitLinkTarget({
      gitUrl: "git@git.example.com:owner/repo.git",
      platform: "gitea",
      apiBaseUrl: "ftp://git.example.com",
    })).toBeNull()
    expect(resolveCommitLinkTarget({
      gitUrl: "git@git.example.com:repo.git", // 缺 owner
      platform: "gitea",
      apiBaseUrl: "https://git.example.com",
    })).toBeNull()
  })
})

describe("commitBrowseUrl", () => {
  it("gitea / github 形如 /commit/，gitlab 形如 /-/commit/", () => {
    const gitea = resolveCommitLinkTarget({ gitUrl: "https://git.example.com/owner/repo.git", platform: "gitea" })!
    expect(commitBrowseUrl(gitea, sha)).toBe(`https://git.example.com/owner/repo/commit/${sha}`)
    const github = resolveCommitLinkTarget({
      gitUrl: "git@github.com:owner/repo.git",
      platform: "github",
      apiBaseUrl: "https://api.github.com",
    })!
    expect(commitBrowseUrl(github, sha)).toBe(`https://github.com/owner/repo/commit/${sha}`)
    const gitlab = resolveCommitLinkTarget({
      gitUrl: "git@gitlab.com:group/sub/repo.git",
      platform: "gitlab",
      apiBaseUrl: "https://gitlab.com",
    })!
    expect(commitBrowseUrl(gitlab, sha)).toBe(`https://gitlab.com/group/sub/repo/-/commit/${sha}`)
  })

  it("目标为 null（无 web 入口仓库）时返回 null", () => {
    expect(commitBrowseUrl(null, sha)).toBeNull()
  })

  it("分支名 / 全 0 哨兵不生成链接", () => {
    const gitea = resolveCommitLinkTarget({ gitUrl: "https://git.example.com/owner/repo.git", platform: "gitea" })!
    expect(commitBrowseUrl(gitea, "main")).toBeNull()
    expect(commitBrowseUrl(gitea, "0".repeat(40))).toBeNull()
    expect(commitBrowseUrl(gitea, null)).toBeNull()
  })
})
