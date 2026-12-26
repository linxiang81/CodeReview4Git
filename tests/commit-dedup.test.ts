import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { expect, it, vi } from "vitest"
import { getDb } from "@/db"
import * as schema from "@/db/schema"
import {
  findLatestEffectiveReviewForCommit,
  isEffectivelyReviewed,
  normalizeFullCommitSha,
} from "@/lib/commit-dedup"

vi.mock("@/db", () => ({ getDb: vi.fn() }))

it("normalizes only full nonzero commit SHAs", () => {
  const sha = "A".repeat(40)
  expect(normalizeFullCommitSha(sha)).toBe(sha.toLowerCase())
  expect(normalizeFullCommitSha("f".repeat(64))).toBe("f".repeat(64))
  for (const invalid of [null, undefined, "abc123", "0".repeat(40), "a".repeat(40) + "\n", "g".repeat(40)]) {
    expect(normalizeFullCommitSha(invalid)).toBeNull()
  }
})

it("treats queued/running and complete success as effective, partial as not effective", () => {
  expect(isEffectivelyReviewed({ status: "queued", errorMessage: null })).toBe(true)
  expect(isEffectivelyReviewed({ status: "running", errorMessage: null })).toBe(true)
  expect(isEffectivelyReviewed({ status: "success", errorMessage: null })).toBe(true)
  expect(isEffectivelyReviewed({ status: "partial", errorMessage: "部分文件审核失败：1/2" })).toBe(false)
  expect(isEffectivelyReviewed({ status: "partial", errorMessage: null })).toBe(false)
  // 历史数据兼容：旧版 partial 记成 success + errorMessage
  expect(isEffectivelyReviewed({ status: "success", errorMessage: "部分文件审核失败：1/2" })).toBe(false)
  expect(isEffectivelyReviewed({ status: "failed", errorMessage: null })).toBe(false)
  expect(isEffectivelyReviewed({ status: "skipped", errorMessage: null })).toBe(false)
})

it("finds the latest effective review by target commit, matching all trigger types and ignoring marker skips", () => {
  const sqlite = new Database(":memory:")
  try {
    const db = drizzle(sqlite, { schema })
    migrate(db, { migrationsFolder: "./drizzle" })
    vi.mocked(getDb).mockReturnValue(db)
    const createdAt = new Date().toISOString()
    const project = db.insert(schema.projects).values({
      name: "Example", slug: "example", gitUrl: "https://example.invalid/project.git", createdAt,
    }).returning().get()
    const otherProject = db.insert(schema.projects).values({
      name: "Other", slug: "other", gitUrl: "https://example.invalid/other.git", createdAt,
    }).returning().get()
    const sha = "a".repeat(40)
    function review(values: Omit<typeof schema.reviewRecords.$inferInsert, "projectId" | "createdAt">, projectId = project.id) {
      return db.insert(schema.reviewRecords).values({ projectId, createdAt, ...values }).returning().get()
    }

    expect(findLatestEffectiveReviewForCommit(project.id, sha)).toBeUndefined()
    // 其他项目的同 commit 不参与
    review({ triggerType: "push", toRef: sha, status: "success" }, otherProject.id)
    expect(findLatestEffectiveReviewForCommit(project.id, sha)).toBeUndefined()

    // push 用 to_ref 匹配（大小写不敏感）
    const push = review({ triggerType: "push", toRef: sha.toUpperCase(), status: "success" })
    expect(findLatestEffectiveReviewForCommit(project.id, sha)?.id).toBe(push.id)
    // manual_branch / manual_commit 用 commit_sha 匹配
    const branch = review({ triggerType: "manual_branch", fromRef: "main", toRef: "feature", commitSha: sha, status: "running" })
    expect(findLatestEffectiveReviewForCommit(project.id, sha)?.id).toBe(branch.id)
    // 标记类 skipped 不参与判定
    review({ triggerType: "push", toRef: sha, status: "skipped", skipReason: "already_reviewed" })
    review({ triggerType: "push", toRef: sha, status: "skipped", skipReason: "duplicate" })
    expect(findLatestEffectiveReviewForCommit(project.id, sha)?.id).toBe(branch.id)
    // 其他 skipped 是真实结果，会覆盖
    const empty = review({ triggerType: "push", toRef: sha, status: "skipped", skipReason: "empty_range" })
    expect(findLatestEffectiveReviewForCommit(project.id, sha)?.id).toBe(empty.id)
    // schedule 记录凭 commit_sha 与 push 互相命中；to_ref 匹配也纳入 schedule
    const scheduled = review({ triggerType: "schedule", commitSha: sha, toRef: sha, status: "success" })
    expect(findLatestEffectiveReviewForCommit(project.id, sha)?.id).toBe(scheduled.id)
    const scheduledByRef = review({ triggerType: "schedule", toRef: sha, status: "running" })
    expect(findLatestEffectiveReviewForCommit(project.id, sha)?.id).toBe(scheduledByRef.id)
    // 短 SHA / 非完整 SHA 不查
    expect(findLatestEffectiveReviewForCommit(project.id, sha.slice(0, 7))).toBeUndefined()
  } finally {
    sqlite.close()
  }
})
