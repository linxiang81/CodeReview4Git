import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { expect, it, vi } from "vitest"
import { getDb } from "@/db"
import * as schema from "@/db/schema"
import { findLatestReviewByCommit, getReviewCommitSha, isFullCommitSha } from "@/lib/review-detail-access"

vi.mock("@/db", () => ({ getDb: vi.fn() }))

it("finds the newest record across commit sources and ignores branch targets", () => {
  const sqlite = new Database(":memory:")
  try {
    const db = drizzle(sqlite, { schema })
    migrate(db, { migrationsFolder: "./drizzle" })
    vi.mocked(getDb).mockReturnValue(db)
    const createdAt = new Date().toISOString()
    const project = db.insert(schema.projects).values({
      name: "Example", slug: "example", gitUrl: "https://example.invalid/project.git", createdAt,
    }).returning().get()
    const sha = "a".repeat(40)
    function review(values: Omit<typeof schema.reviewRecords.$inferInsert, "projectId" | "createdAt">) {
      return db.insert(schema.reviewRecords).values({ projectId: project.id, createdAt, ...values })
        .returning().get()
    }

    expect(findLatestReviewByCommit(sha)).toBeUndefined()
    const push = review({ triggerType: "push", toRef: sha.toUpperCase(), status: "success" })
    expect(findLatestReviewByCommit(sha)?.id).toBe(push.id)
    const manual = review({ triggerType: "manual_commit", commitSha: sha })
    expect(findLatestReviewByCommit(sha.toUpperCase())?.id).toBe(manual.id)
    const duplicate = review({ triggerType: "push", toRef: sha, status: "skipped", skipReason: "duplicate" })
    expect(findLatestReviewByCommit(sha)).toMatchObject({ id: duplicate.id, status: "skipped" })
    const retried = review({ triggerType: "retry", toRef: sha, retryOfId: duplicate.id })
    const retriedAgain = review({ triggerType: "retry", toRef: sha, retryOfId: retried.id })
    const branch = review({ triggerType: "manual_branch", toRef: sha })
    const branchRetry = review({ triggerType: "retry", toRef: sha, retryOfId: branch.id })
    expect(findLatestReviewByCommit(sha)?.id).toBe(retriedAgain.id)
    expect(getReviewCommitSha(retriedAgain)).toBe(sha)
    expect(getReviewCommitSha(branchRetry)).toBeNull()
    // worker 解析出完整目标 SHA 后写入 manual_branch 的 commit_sha：
    // 原记录与其 retry 在「按提交查看」里都被识别为同一提交
    const resolvedBranch = review({ triggerType: "manual_branch", toRef: "feature", commitSha: sha })
    expect(findLatestReviewByCommit(sha)?.id).toBe(resolvedBranch.id)
    expect(getReviewCommitSha(resolvedBranch)).toBe(sha)
    const resolvedBranchRetry = review({
      triggerType: "retry", toRef: "feature", commitSha: sha, retryOfId: resolvedBranch.id,
    })
    expect(findLatestReviewByCommit(sha)?.id).toBe(resolvedBranchRetry.id)
    expect(getReviewCommitSha(resolvedBranchRetry)).toBe(sha)
    // schedule 仅 toRef 为完整 SHA（无 commitSha）也要能按提交查回，其重试链同样识别
    const scheduledByRef = review({ triggerType: "schedule", toRef: sha })
    expect(findLatestReviewByCommit(sha)?.id).toBe(scheduledByRef.id)
    expect(getReviewCommitSha(scheduledByRef)).toBe(sha)
    const scheduledByRefRetry = review({
      triggerType: "retry", toRef: sha, retryOfId: scheduledByRef.id,
    })
    expect(findLatestReviewByCommit(sha)?.id).toBe(scheduledByRefRetry.id)
    expect(getReviewCommitSha(scheduledByRefRetry)).toBe(sha)
  } finally {
    sqlite.close()
  }
})

it("accepts only full, nonzero hexadecimal object IDs", () => {
  expect(isFullCommitSha("F".repeat(64))).toBe(true)
  for (const invalid of [null, "abcdef0", "0".repeat(40), "a".repeat(40) + "\n", "x".repeat(40)]) {
    expect(isFullCommitSha(invalid)).toBe(false)
  }
})
