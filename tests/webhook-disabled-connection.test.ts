import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { expect, it, vi } from "vitest"
import { getDb } from "@/db"
import * as schema from "@/db/schema"
import { POST } from "@/app/api/webhook/[projectId]/route"
import { encryptSecret } from "@/lib/crypto"

process.env.CRED_MASTER_KEY = "test-master-key-for-webhook-disabled-connection"

vi.mock("@/db", () => ({ getDb: vi.fn() }))
vi.mock("@/lib/worker", () => ({ notifyWorker: vi.fn() }))

/**
 * webhook 入口在连接停用时必须拒收 push。
 *
 * 不拒收的后果：每个 push 都会建一条审核记录，worker 再因「连接已停用」
 * 把它标成失败——审核记录列表里全是无意义的失败条目。
 */
it("Git 连接停用时 webhook 拒收 push，不建审核记录", async () => {
  const sqlite = new Database(":memory:")
  try {
    const db = drizzle(sqlite, { schema })
    migrate(db, { migrationsFolder: "./drizzle" })
    vi.mocked(getDb).mockReturnValue(db)

    const connId = db
      .insert(schema.gitConnections)
      .values({
        name: "停用的连接",
        platform: "gitlab",
        apiBaseUrl: "https://gitlab.example.com",
        usernameEnc: encryptSecret("u"),
        passwordEnc: encryptSecret("p"),
        enabled: false,
        createdAt: new Date().toISOString(),
      })
      .returning({ id: schema.gitConnections.id })
      .get()

    const { id } = db
      .insert(schema.projects)
      .values({
        name: "Test",
        slug: "test-disabled-conn",
        gitUrl: "https://gitlab.example.com/o/r.git",
        gitConnectionId: connId.id,
        platform: "gitlab",
        apiBaseUrl: "https://gitlab.example.com",
        webhookSecret: "test-secret",
        status: "active",
        createdAt: new Date().toISOString(),
      })
      .returning({ id: schema.projects.id })
      .get()

    const zero = "0".repeat(40)
    const head = "a".repeat(40)
    const res = await POST(
      new Request(`http://localhost/api/webhook/${id}?secret=test-secret`, {
        method: "POST",
        headers: { "X-Gitlab-Token": "test-secret" },
        body: JSON.stringify({
          object_kind: "push",
          ref: "refs/heads/main",
          before: zero,
          after: head,
          project: { path_with_namespace: "o/r" },
          commits: [],
          total_commits_count: 1,
          user_name: "u",
        }),
      }),
      { params: Promise.resolve({ projectId: String(id) }) },
    )

    expect(res.status).toBe(403)
    const body = (await res.json()) as { error: string }
    expect(body.error).toContain("Git 连接已停用")
    // 关键：一条审核记录都不该建
    expect(db.select().from(schema.reviewRecords).all()).toHaveLength(0)
    expect(db.select().from(schema.pushEvents).all()).toHaveLength(0)
  } finally {
    sqlite.close()
  }
})
