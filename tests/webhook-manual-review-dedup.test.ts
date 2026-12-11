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

it("does not let a manual commit-range review block push deduplication", async () => {
  const sqlite = new Database(":memory:")
  try {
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

    const before = "b".repeat(40)
    const after = "a".repeat(40)

    // 手动 commit 对比也用 from_ref / to_ref 落库（目标 commit 同时进 commit_sha）
    const manual = db.insert(schema.reviewRecords).values({
      projectId: id,
      triggerType: "manual_commit",
      fromRef: before,
      toRef: after,
      commitSha: after,
      status: "queued",
      createdAt: new Date().toISOString(),
    }).returning({ id: schema.reviewRecords.id }).get()

    // 同 from/to 的 push 投递：不应被手动记录挡成 duplicate
    const res = await POST(new Request(`http://localhost/api/webhook/${id}?secret=test-secret`, {
      method: "POST",
      headers: { "X-Gitlab-Token": "test-secret" },
      body: JSON.stringify({ ref: "refs/heads/main", before, after, commits: [] }),
    }), { params: Promise.resolve({ projectId: String(id) }) })

    expect(res.status).toBe(202)
    const body = await res.json()
    expect(body.skipped).toBeUndefined()
    expect(body.recordId).toBeDefined()
    expect(body.existingId).toBeUndefined()
    const pushRecord = db.select().from(schema.reviewRecords).where(eq(schema.reviewRecords.id, body.recordId)).get()
    expect(pushRecord).toMatchObject({ triggerType: "push", fromRef: before, toRef: after, status: "queued" })

    // 手动记录本身不受影响，仍在库里
    expect(db.select().from(schema.reviewRecords).where(eq(schema.reviewRecords.id, manual.id)).get()).toMatchObject({
      triggerType: "manual_commit", status: "queued",
    })

    // 但 push 之间仍然判重（同一 from/to 的第二次投递）
    const again = await POST(new Request(`http://localhost/api/webhook/${id}?secret=test-secret`, {
      method: "POST",
      headers: { "X-Gitlab-Token": "test-secret" },
      body: JSON.stringify({ ref: "refs/heads/main", before, after, commits: [] }),
    }), { params: Promise.resolve({ projectId: String(id) }) })
    expect(await again.json()).toMatchObject({ skipped: "duplicate", existingId: body.recordId })
  } finally {
    sqlite.close()
  }
})
