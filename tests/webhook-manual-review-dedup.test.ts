import Database from "better-sqlite3"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { expect, it, vi } from "vitest"
import { getDb } from "@/db"
import * as schema from "@/db/schema"
import { POST } from "@/app/api/webhook/[projectId]/route"

vi.mock("@/db", () => ({ getDb: vi.fn() }))
vi.mock("@/lib/worker", () => ({ notifyWorker: vi.fn() }))

function setup() {
  const sqlite = new Database(":memory:")
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: "./drizzle" })
  vi.mocked(getDb).mockReturnValue(db)
  const connection = db.insert(schema.gitConnections).values({
    name: "test-conn",
    platform: "gitlab",
    apiBaseUrl: "https://gitlab.example.com",
    passwordEnc: "not-a-real-cipher",
    enabled: true,
    createdAt: new Date().toISOString(),
  }).returning({ id: schema.gitConnections.id }).get()
  const { id } = db.insert(schema.projects).values({
    name: "Test",
    slug: "test",
    gitUrl: "https://example.invalid/test/repo.git",
    gitConnectionId: connection.id,
    platform: "gitlab",
    webhookSecret: "test-secret",
    createdAt: new Date().toISOString(),
  }).returning({ id: schema.projects.id }).get()
  return { sqlite, db, projectId: id }
}

it("deduplicates push by target commit across all record types and only counts the latest effective result", async () => {
  const { sqlite, db, projectId } = setup()
  try {
    const before = "b".repeat(40)
    const after = "a".repeat(40)
    const createdAt = new Date().toISOString()
    function push() {
      return POST(new Request(`http://localhost/api/webhook/${projectId}?secret=test-secret`, {
        method: "POST",
        headers: { "X-Gitlab-Token": "test-secret" },
        body: JSON.stringify({ ref: "refs/heads/main", before, after, commits: [] }),
      }), { params: Promise.resolve({ projectId: String(projectId) }) })
    }
    function manual(values: Partial<typeof schema.reviewRecords.$inferInsert>) {
      return db.insert(schema.reviewRecords).values({
        projectId, triggerType: "manual_commit", commitSha: after, createdAt, ...values,
      }).returning().get()
    }

    // 手动 commit 审核进行中（同目标 commit）→ push 跳过，落 skipped/already_reviewed 记录
    const queuedManual = manual({ status: "queued" })
    const first = await push()
    expect(first.status).toBe(202)
    expect(await first.json()).toMatchObject({ skipped: "already_reviewed", existingId: queuedManual.id })
    const marker = db.select().from(schema.reviewRecords)
      .where(eq(schema.reviewRecords.projectId, projectId)).orderBy(schema.reviewRecords.id).all()
      .find((r) => r.skipReason === "already_reviewed")
    expect(marker).toMatchObject({ triggerType: "push", status: "skipped", skipReason: "already_reviewed" })

    // 最新一条有效结果是 failed → 照常入队
    manual({ status: "failed" })
    const second = await push()
    const secondBody = await second.json()
    expect(secondBody.recordId).toBeDefined()
    expect(secondBody.skipped).toBeUndefined()

    // 现在最新一条有效结果是刚入队的 push（queued）→ 再次 push 跳过
    expect(await (await push()).json()).toMatchObject({
      skipped: "already_reviewed",
      existingId: secondBody.recordId,
    })

    // 最新一条是 partial（部分完成）→ 不算有效审核，照常入队
    db.update(schema.reviewRecords)
      .set({ status: "partial", errorMessage: "部分文件审核失败：1/2" })
      .where(eq(schema.reviewRecords.id, secondBody.recordId))
      .run()
    const third = await push()
    const thirdBody = await third.json()
    expect(thirdBody).toHaveProperty("recordId")

    // 完整 success（无 errorMessage）后再次 push → 跳过
    db.update(schema.reviewRecords)
      .set({ status: "success", errorMessage: null })
      .where(eq(schema.reviewRecords.id, thirdBody.recordId))
      .run()
    expect(await (await push()).json()).toMatchObject({
      skipped: "already_reviewed",
      existingId: thirdBody.recordId,
    })

    // 历史兼容：success + errorMessage 仍不算有效审核
    db.update(schema.reviewRecords)
      .set({ status: "success", errorMessage: "部分文件审核失败：1/2" })
      .where(eq(schema.reviewRecords.id, thirdBody.recordId))
      .run()
    expect(await (await push()).json()).toHaveProperty("recordId")
  } finally {
    sqlite.close()
  }
})
