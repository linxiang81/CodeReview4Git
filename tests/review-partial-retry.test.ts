import Database from "better-sqlite3"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { expect, it, vi } from "vitest"
import { getDb } from "@/db"
import * as schema from "@/db/schema"
import { POST as retryReview } from "@/app/api/reviews/[id]/route"
import { requireUser } from "@/lib/auth"
import { notifyWorker } from "@/lib/worker"

vi.mock("@/db", () => ({ getDb: vi.fn() }))
vi.mock("@/lib/worker", () => ({ notifyWorker: vi.fn() }))
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(),
  requireUser: vi.fn(),
}))

function setup() {
  const sqlite = new Database(":memory:")
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: "./drizzle" })
  vi.mocked(getDb).mockReturnValue(db)
  vi.mocked(requireUser).mockResolvedValue({} as Awaited<ReturnType<typeof requireUser>>)
  const now = new Date().toISOString()
  const llm = db.insert(schema.llmConfigs).values({
    name: "LLM",
    baseUrl: "https://llm.example.com/v1",
    apiKeyEnc: "enc",
    modelName: "model",
    createdAt: now,
  }).returning().get()
  const project = db.insert(schema.projects).values({
    name: "Test",
    slug: "test-partial-retry",
    gitUrl: "https://example.invalid/test/repo.git",
    llmConfigId: llm.id,
    createdAt: now,
  }).returning().get()
  return { sqlite, db, project, llm, now }
}

it("allows manual retry of a partial record and copies its review scope", async () => {
  const { sqlite, db, project, llm, now } = setup()
  try {
    const sha = "a".repeat(40)
    const partial = db.insert(schema.reviewRecords).values({
      projectId: project.id,
      triggerType: "push",
      fromRef: "b".repeat(40),
      toRef: sha,
      commitSha: sha,
      branch: "main",
      mainAuthorName: "Alice",
      mainAuthorEmail: "alice@example.com",
      authorsJson: JSON.stringify([{ name: "Alice", email: "alice@example.com" }]),
      llmConfigId: llm.id,
      status: "partial",
      errorMessage: "部分文件审核失败：2/17（provider）",
      commentsCount: 3,
      reportPath: "/tmp/partial.json",
      createdAt: now,
    }).returning().get()

    const res = await retryReview(new Request(`http://localhost/api/reviews/${partial.id}`, { method: "POST" }), {
      params: Promise.resolve({ id: String(partial.id) }),
    })
    expect(res.status).toBe(202)
    const { recordId } = await res.json() as { recordId: number }
    const retried = db.select().from(schema.reviewRecords).where(eq(schema.reviewRecords.id, recordId)).get()
    expect(retried).toMatchObject({
      triggerType: "retry",
      status: "queued",
      retryOfId: partial.id,
      fromRef: partial.fromRef,
      toRef: sha,
      commitSha: sha,
      branch: "main",
      mainAuthorName: "Alice",
      mainAuthorEmail: "alice@example.com",
      authorsJson: partial.authorsJson,
      llmConfigId: llm.id,
    })
    expect(notifyWorker).toHaveBeenCalled()

    // 连续重试（对重试产生的记录再次重试）同样允许
    db.update(schema.reviewRecords)
      .set({ status: "partial", errorMessage: "部分文件审核失败：1/17（timeout）" })
      .where(eq(schema.reviewRecords.id, recordId))
      .run()
    const again = await retryReview(new Request(`http://localhost/api/reviews/${recordId}`, { method: "POST" }), {
      params: Promise.resolve({ id: String(recordId) }),
    })
    expect(again.status).toBe(202)
    const againBody = await again.json() as { recordId: number }
    expect(db.select().from(schema.reviewRecords).where(eq(schema.reviewRecords.id, againBody.recordId)).get())
      .toMatchObject({ triggerType: "retry", retryOfId: recordId, commitSha: sha, status: "queued" })
  } finally {
    sqlite.close()
  }
})

it("still rejects manual retry for a complete success record", async () => {
  const { sqlite, db, project, now } = setup()
  try {
    const success = db.insert(schema.reviewRecords).values({
      projectId: project.id,
      triggerType: "push",
      toRef: "c".repeat(40),
      branch: "main",
      status: "success",
      createdAt: now,
    }).returning().get()
    const res = await retryReview(new Request(`http://localhost/api/reviews/${success.id}`, { method: "POST" }), {
      params: Promise.resolve({ id: String(success.id) }),
    })
    expect(res.status).toBe(400)
  } finally {
    sqlite.close()
  }
})
