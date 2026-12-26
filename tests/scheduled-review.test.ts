import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getDb } from "@/db"
import * as schema from "@/db/schema"
import { listSuccessfulAutoReviewsForBranch } from "@/lib/commit-dedup"
import {
  isAncestor,
  resolveBranchTip,
  resolveScheduledRange,
} from "@/lib/scheduled-review"

vi.mock("@/db", () => ({ getDb: vi.fn() }))

let repo: string
let sqlite: Database.Database
let projectId: number
const createdAt = new Date().toISOString()

function git(...args: string[]) {
  return execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim()
}

function commit(file: string) {
  fs.writeFileSync(path.join(repo, file), "value = 1\n")
  git("add", file)
  git("commit", "-qm", file)
  return git("rev-parse", "HEAD")
}

function review(values: Partial<typeof schema.reviewRecords.$inferInsert>) {
  return (getDb().insert(schema.reviewRecords).values({
    projectId,
    triggerType: "push",
    status: "success",
    createdAt,
    ...values,
  }).returning().get())
}

beforeEach(() => {
  sqlite = new Database(":memory:")
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: "./drizzle" })
  vi.mocked(getDb).mockReturnValue(db)
  const project = getDb().insert(schema.projects).values({
    name: "Example",
    slug: "example",
    gitUrl: "https://example.invalid/project.git",
    createdAt,
  }).returning().get()
  projectId = project.id

  fs.mkdirSync(".test_assets", { recursive: true })
  repo = fs.mkdtempSync(path.resolve(".test_assets", "schedule-"))
  git("init", "-qb", "main")
  git("config", "user.name", "Test")
  git("config", "user.email", "test@example.invalid")
  git("config", "commit.gpgsign", "false")
})

afterEach(() => {
  sqlite.close()
  fs.rmSync(repo, { force: true, recursive: true })
})

describe("resolveScheduledRange", () => {
  it("increments from the latest successful automatic review on the branch", async () => {
    const base = commit("base.ts")
    git("checkout", "-qb", "feature")
    commit("first.ts")
    const tip = commit("second.ts")
    git("update-ref", "refs/remotes/origin/feature", tip)
    review({ triggerType: "push", branch: "feature", toRef: base, status: "success" })

    expect(await resolveScheduledRange(repo, {
      projectId, branch: "feature", defaultBranch: "main", tip,
    })).toEqual({ fromRef: base, toRef: tip, commitSha: tip, branch: "feature" })
  }, 20000)

  it("does not use failed/partial/queued/running or manual successful records as baseline", async () => {
    const base = commit("base.ts")
    const tip = commit("next.ts")
    git("update-ref", "refs/remotes/origin/main", tip)
    review({ triggerType: "push", branch: "main", toRef: base, status: "failed" })
    review({ triggerType: "push", branch: "main", toRef: base, status: "partial" })
    review({ triggerType: "push", branch: "main", toRef: base, status: "queued" })
    review({ triggerType: "push", branch: "main", toRef: base, status: "running" })
    review({ triggerType: "manual_branch", branch: "main", toRef: "main", commitSha: base, status: "success" })

    // default branch without baseline falls back to single-commit mode
    expect(await resolveScheduledRange(repo, {
      projectId, branch: "main", defaultBranch: "main", tip,
    })).toEqual({ fromRef: null, toRef: null, commitSha: tip, branch: "main" })
  }, 20000)

  it("falls back to single-commit mode on default branch (including root commit) and missing default branch", async () => {
    const root = commit("root.ts")
    git("update-ref", "refs/remotes/origin/main", root)
    expect(await resolveScheduledRange(repo, {
      projectId, branch: "main", defaultBranch: "main", tip: root,
    })).toEqual({ fromRef: null, toRef: null, commitSha: root, branch: "main" })

    const base = commit("second.ts")
    git("checkout", "-qb", "feature")
    const tip = commit("third.ts")
    expect(await resolveScheduledRange(repo, {
      projectId, branch: "feature", defaultBranch: "no-such-default", tip,
    })).toEqual({ fromRef: null, toRef: null, commitSha: tip, branch: "feature" })
    expect(await isAncestor(repo, base, tip)).toBe(true)
  }, 20000)

  it("uses merge-base with default branch for the first review on a feature branch and skips when merged", async () => {
    const base = commit("base.ts")
    git("checkout", "-qb", "feature")
    commit("first.ts")
    const tip = commit("second.ts")
    git("update-ref", "refs/remotes/origin/main", base)
    git("update-ref", "refs/remotes/origin/feature", tip)
    expect(await resolveScheduledRange(repo, {
      projectId, branch: "feature", defaultBranch: "main", tip,
    })).toEqual({ fromRef: base, toRef: tip, commitSha: tip, branch: "feature" })

    // branch tip already merged into / equal to default branch base -> nothing new
    git("update-ref", "refs/remotes/origin/feature", base)
    expect(await resolveScheduledRange(repo, {
      projectId, branch: "feature", defaultBranch: "main", tip: base,
    })).toBeNull()
  }, 20000)

  it("falls back after force push when previous baseline is no longer an ancestor", async () => {
    const oldBase = commit("old-base.ts")
    const oldTip = commit("old-tip.ts")
    git("update-ref", "refs/remotes/origin/main", oldTip)
    review({ triggerType: "push", branch: "main", toRef: oldTip, status: "success" })

    git("checkout", "-q", oldBase)
    const rewritten = commit("rewritten.ts")
    git("update-ref", "refs/remotes/origin/main", rewritten)
    expect(await resolveScheduledRange(repo, {
      projectId, branch: "main", defaultBranch: "main", tip: rewritten,
    })).toEqual({ fromRef: null, toRef: null, commitSha: rewritten, branch: "main" })
    expect(await resolveBranchTip(repo, "missing-branch")).toBeNull()
    // oldBase exists as ancestor of oldTip but not of rewritten history
    expect(await isAncestor(repo, oldTip, rewritten)).toBe(false)
  }, 20000)
})

describe("listSuccessfulAutoReviewsForBranch", () => {
  it("returns only push/schedule and retry-of-auto successes with full target SHAs", () => {
    const a = "a".repeat(40)
    const b = "b".repeat(40)
    const c = "c".repeat(40)
    const failed = review({ triggerType: "push", branch: "main", toRef: a, status: "failed" })
    const push = review({ triggerType: "push", branch: "main", toRef: b, status: "success" })
    const partial = review({ triggerType: "schedule", branch: "main", commitSha: c, toRef: c, status: "partial" })
    const manual = review({ triggerType: "manual_branch", branch: "main", toRef: "main", commitSha: a })
    const manualRetry = review({ triggerType: "retry", branch: "main", retryOfId: manual.id, commitSha: a })
    const schedule = review({ triggerType: "schedule", branch: "main", commitSha: b, toRef: b })
    const pushRetry = review({ triggerType: "retry", branch: "main", retryOfId: push.id, toRef: b })
    const pushRetry2 = review({ triggerType: "retry", branch: "main", retryOfId: pushRetry.id, toRef: b })
    review({ triggerType: "push", branch: "other", toRef: a })

    expect(listSuccessfulAutoReviewsForBranch(projectId, "main")).toEqual([
      { id: pushRetry2.id, sha: b },
      { id: pushRetry.id, sha: b },
      { id: schedule.id, sha: b },
      { id: push.id, sha: b },
    ])
    expect(failed.status).toBe("failed")
    expect(partial.status).toBe("partial")
    expect(manualRetry.triggerType).toBe("retry")
  })
})

describe("listSuccessfulAutoReviewsForBranch retry ancestry isolation", () => {
  it("rejects retries whose parent is in another project, missing, or null", () => {
    const a = "f".repeat(40)
    const otherProject = getDb().insert(schema.projects).values({
      name: "Other", slug: "other", gitUrl: "https://example.invalid/other.git", createdAt,
    }).returning().get()
    const foreignPush = getDb().insert(schema.reviewRecords).values({
      projectId: otherProject.id,
      triggerType: "push",
      branch: "main",
      toRef: a,
      status: "success",
      createdAt,
    }).returning().get()
    review({ triggerType: "retry", branch: "main", retryOfId: foreignPush.id, toRef: a })
    review({ triggerType: "retry", branch: "main", retryOfId: 999999, toRef: a })
    review({ triggerType: "retry", branch: "main", retryOfId: null, toRef: a })
    expect(listSuccessfulAutoReviewsForBranch(projectId, "main")).toEqual([])

    // 同项目内多级 retry 仍可溯源到 push
    const push = review({ triggerType: "push", branch: "main", toRef: a })
    const r1 = review({ triggerType: "retry", branch: "main", retryOfId: push.id, toRef: a })
    const r2 = review({ triggerType: "retry", branch: "main", retryOfId: r1.id, toRef: a })
    expect(listSuccessfulAutoReviewsForBranch(projectId, "main")).toEqual([
      { id: r2.id, sha: a },
      { id: r1.id, sha: a },
      { id: push.id, sha: a },
    ])
  })
})
