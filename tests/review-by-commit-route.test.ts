import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { expect, it, vi } from "vitest"
import { getDb } from "@/db"
import * as schema from "@/db/schema"
import { GET } from "@/app/reviews/commit/[commitId]/route"

vi.mock("@/db", () => ({ getDb: vi.fn() }))

// 本地址可匿名查看：跳过会话门禁（requireReviewViewAccess），其余逻辑（按 SHA 查记录）用真实实现
vi.mock("@/lib/review-detail-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/review-detail-access")>()
  return { ...actual, requireReviewViewAccess: vi.fn(async () => null) }
})

/**
 * /reviews/commit/{sha} 是可匿名读取的 JSON 出口，record 不得外泄作者姓名/邮箱类字段
 * （mainAuthorName / mainAuthorEmail / authorsJson / latestCommitterName，及误写的 authorJson），
 * 也不得外泄服务器本地路径 reportPath 与内部 llmConfigId；其余字段（如 status、latestCommitMessage）保留。
 */
it("strips author name/email fields (and internal fields) from record", async () => {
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
    db.insert(schema.reviewRecords).values({
      projectId: project.id, createdAt,
      triggerType: "push", toRef: sha, status: "success",
      mainAuthorName: "Alice SecretName",
      mainAuthorEmail: "alice-secret@example.com",
      authorsJson: JSON.stringify([
        { name: "Alice SecretName", email: "alice-secret@example.com" },
        { name: "Bob SecretName", email: "bob-secret@example.com" },
      ]),
      latestCommitterName: "Carol SecretName",
      latestCommitMessage: "fix: something",
      reportPath: "/srv/private/report.json",
    }).run()

    const res = await GET(
      new Request(`http://localhost/reviews/commit/${sha}`),
      { params: Promise.resolve({ commitId: sha }) },
    )
    expect(res.status).toBe(200)
    const body = (await res.json()) as { record: Record<string, unknown> }
    for (const key of [
      "mainAuthorName", "mainAuthorEmail", "authorsJson", "authorJson",
      "latestCommitterName", "reportPath", "llmConfigId",
    ]) {
      expect(body.record).not.toHaveProperty(key)
    }
    expect(body.record).toMatchObject({ status: "success", latestCommitMessage: "fix: something" })
    const serialized = JSON.stringify(body)
    expect(serialized).not.toContain("Alice SecretName")
    expect(serialized).not.toContain("alice-secret@example.com")
    expect(serialized).not.toContain("bob-secret@example.com")
    expect(serialized).not.toContain("Carol SecretName")
    expect(serialized).not.toContain("/srv/private/report.json")
  } finally {
    sqlite.close()
  }
})
