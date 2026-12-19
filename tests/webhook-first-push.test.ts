import Database from "better-sqlite3"
import { eq } from "drizzle-orm"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { expect, it, vi } from "vitest"
import { getDb } from "@/db"
import * as schema from "@/db/schema"
import { POST } from "@/app/api/webhook/[projectId]/route"
import { POST as retryReview } from "@/app/api/reviews/[id]/route"
import { requireUser } from "@/lib/auth"
import { notifyWorker } from "@/lib/worker"

vi.mock("@/db", () => ({ getDb: vi.fn() }))
vi.mock("@/lib/worker", () => ({ notifyWorker: vi.fn() }))
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth")>(),
  requireUser: vi.fn(),
}))

it("queues a first push, deduplicates redelivery, and ignores deletion", async () => {
  const sqlite = new Database(":memory:")
  try {
    const db = drizzle(sqlite, { schema })
    migrate(db, { migrationsFolder: "./drizzle" })
    vi.mocked(getDb).mockReturnValue(db)
    // 项目必须绑定一条可用的 Git 连接：webhook 入口会拒收「未绑定 / 连接已删 /
    // 连接已停用」的 push（否则 push 会入队、再被 worker 标成无意义的失败记录）。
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

    const zero = "0".repeat(40)
    const head = "a".repeat(40)
    function push(branch: string, before: string, after: string) {
      return POST(new Request(`http://localhost/api/webhook/${id}?secret=test-secret`, {
        method: "POST",
        headers: { "X-Gitlab-Token": "test-secret" },
        body: JSON.stringify({ ref: `refs/heads/${branch}`, before, after, commits: [] }),
      }), { params: Promise.resolve({ projectId: String(id) }) })
    }

    const first = await push("feature", zero, head)
    const { recordId } = await first.json()
    expect(first.status).toBe(202)
    expect(db.select().from(schema.reviewRecords).where(eq(schema.reviewRecords.id, recordId)).get()).toMatchObject({
      fromRef: zero, toRef: head, status: "queued", branch: "feature",
    })
    expect(await (await push("feature", zero, head)).json()).toMatchObject({ skipped: "already_reviewed", existingId: recordId })
    // 只看目标 commit id：不同分支推到同一目标提交也跳过
    expect(await (await push("other", zero, head)).json()).toMatchObject({ skipped: "already_reviewed", existingId: recordId })
    expect(await (await push("feature", head, zero)).json()).toMatchObject({ ignored: "branch_deleted" })
    expect(notifyWorker).toHaveBeenCalledTimes(1)

    const legacy = db.insert(schema.reviewRecords).values({
      projectId: id,
      triggerType: "push",
      fromRef: zero,
      toRef: head,
      branch: "legacy",
      status: "skipped",
      skipReason: "new_branch_first_push",
      createdAt: new Date().toISOString(),
    }).returning({ id: schema.reviewRecords.id }).get()
    vi.mocked(requireUser).mockResolvedValue({} as Awaited<ReturnType<typeof requireUser>>)
    const retry = await retryReview(new Request(`http://localhost/api/reviews/${legacy.id}`, { method: "POST" }), {
      params: Promise.resolve({ id: String(legacy.id) }),
    })
    expect(retry.status).toBe(202)
    const retried = await retry.json()
    expect(db.select().from(schema.reviewRecords).where(eq(schema.reviewRecords.id, retried.recordId)).get()).toMatchObject({
      triggerType: "retry", fromRef: zero, toRef: head, status: "queued", branch: "legacy", retryOfId: legacy.id,
    })
    expect(notifyWorker).toHaveBeenCalledTimes(2)
  } finally {
    sqlite.close()
  }
})
