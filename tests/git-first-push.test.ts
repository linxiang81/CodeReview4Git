import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { resolveFirstPushRange } from "@/lib/git-first-push"
import { collectScopeCommitLog } from "@/lib/git-scope"

let repo: string

function git(...args: string[]) {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim()
}

function commit(file: string) {
  fs.writeFileSync(path.join(repo, file), "value = 1\n")
  git("add", file)
  git("commit", "-qm", file)
  return git("rev-parse", "HEAD")
}

beforeEach(() => {
  fs.mkdirSync(".test_assets", { recursive: true })
  repo = fs.mkdtempSync(path.resolve(".test_assets", "first-push-"))
  git("init", "-qb", "main")
  git("config", "user.name", "Test")
  git("config", "user.email", "test@example.invalid")
  git("config", "commit.gpgsign", "false")
})

afterEach(() => {
  fs.rmSync(repo, { force: true, recursive: true })
})

describe("resolveFirstPushRange", () => {
  it("includes both new commits and uses the configured default branch's common ancestor", async () => {
    const base = commit("base.py")
    git("checkout", "-qb", "feature")
    const first = commit("first.py")
    const tip = commit("second.py")
    git("update-ref", "refs/remotes/origin/feature", tip)
    git("update-ref", "refs/remotes/origin/other", first)
    git("checkout", "-q", "main")
    git("update-ref", "refs/remotes/origin/main", commit("main.py"))

    expect(await resolveFirstPushRange(repo, tip, "feature", "main")).toEqual({ kind: "range", from: base, ocrTo: tip })
    expect(await resolveFirstPushRange(repo, tip, "feature", null)).toEqual({ kind: "range", from: first, ocrTo: tip })

    git("update-ref", "refs/remotes/origin/copy", tip)
    expect(await resolveFirstPushRange(repo, tip, "feature", "main")).toEqual({ kind: "empty" })
  }, 15000)

  it.each([false, true])("reviews the entire initial tree and logs real commits (unrelated branch: %s)", async (unrelatedBranch) => {
    if (unrelatedBranch) {
      git("update-ref", "refs/remotes/origin/other", commit("other.py"))
      git("checkout", "-q", "--orphan", "initial")
      git("rm", "-qrf", ".")
    }
    const root = commit("root.py")
    const tip = commit("second.py")
    git("update-ref", "refs/remotes/origin/main", tip)
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main")
    const refs = git("show-ref")

    const range = await resolveFirstPushRange(repo, tip, "main", "main")
    if (range.kind !== "range") throw new Error("expected first-push range")
    expect(git("merge-base", range.from, range.ocrTo)).toBe(range.from)
    expect(git("diff", "--name-only", range.from, range.ocrTo).split(/\r?\n/)).toEqual(["root.py", "second.py"])
    expect(git("show-ref")).toBe(refs)

    const snapshot = await collectScopeCommitLog(repo, { kind: "range", from: range.from, to: tip })
    expect(snapshot?.total).toBe(2)
    expect(snapshot?.newest.map((entry) => entry.sha)).toEqual([tip, root])
  }, 15000)
})
