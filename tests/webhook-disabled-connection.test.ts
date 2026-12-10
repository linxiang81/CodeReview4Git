import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { eq } from "drizzle-orm"
import { expect, it, vi } from "vitest"
import { getDb } from "@/db"
import * as schema from "@/db/schema"
import { POST } from "@/app/api/webhook/[projectId]/route"
import { encryptSecret } from "@/lib/crypto"

process.env.CRED_MASTER_KEY = "test-master-key-for-webhook-disabled-connection"

vi.mock("@/db", () => ({ getDb: vi.fn() }))
vi.mock("@/lib/worker", () => ({ notifyWorker: vi.fn() }))

/**
 * webhook 入口在 Git 连接不可用时必须拒收 push。
 *
 * 不拒收的后果：每个 push 都会建一条审核记录，worker 再因「连接不可用」
 * 把它标成失败——审核记录列表里全是无意义的失败条目。
 *
 * 覆盖三种情况：连接已停用 / 连接已被删除 / 项目未绑定连接。
 * 只判「连接存在且停用」是不够的：连接被删后 git_connection_id 会被
 * ON DELETE SET NULL 置空，push 会穿透到 secret 校验并成功入队。
 */
function makeProject(overrides: Partial<typeof schema.projects.$inferInsert> = {}) {
  const sqlite = new Database(":memory:")
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: "./drizzle" })
  vi.mocked(getDb).mockReturnValue(db)
  return { sqlite, db }
}

function addConnection(
  db: ReturnType<typeof drizzle<typeof schema>>,
  overrides: Partial<typeof schema.gitConnections.$inferInsert> = {},
) {
  return db
    .insert(schema.gitConnections)
    .values({
      name: "连接",
      platform: "gitlab",
      apiBaseUrl: "https://gitlab.example.com",
      usernameEnc: encryptSecret("u"),
      passwordEnc: encryptSecret("p"),
      enabled: true,
      createdAt: new Date().toISOString(),
      ...overrides,
    })
    .returning({ id: schema.gitConnections.id })
    .get()
}

async function push(projectId: number) {
  return POST(
    new Request(`http://localhost/api/webhook/${projectId}?secret=test-secret`, {
      method: "POST",
      headers: { "X-Gitlab-Token": "test-secret" },
      body: JSON.stringify({
        object_kind: "push",
        ref: "refs/heads/main",
        before: "0".repeat(40),
        after: "a".repeat(40),
        project: { path_with_namespace: "o/r" },
        commits: [],
        total_commits_count: 1,
        user_name: "u",
      }),
    }),
    { params: Promise.resolve({ projectId: String(projectId) }) },
  )
}

it("Git 连接停用时 webhook 拒收 push，不建审核记录", async () => {
  const { sqlite, db } = makeProject()
  try {
    const conn = addConnection(db, { enabled: false })
    const { id } = db
      .insert(schema.projects)
      .values({
        name: "Test",
        slug: "test-disabled-conn",
        gitUrl: "https://gitlab.example.com/o/r.git",
        gitConnectionId: conn.id,
        platform: "gitlab",
        apiBaseUrl: "https://gitlab.example.com",
        webhookSecret: "test-secret",
        status: "active",
        createdAt: new Date().toISOString(),
      })
      .returning({ id: schema.projects.id })
      .get()

    const res = await push(id)
    expect(res.status).toBe(403)
    const body = (await res.json()) as { error: string }
    expect(body.error).toContain("Git 连接已停用")
    expect(db.select().from(schema.reviewRecords).all()).toHaveLength(0)
    expect(db.select().from(schema.pushEvents).all()).toHaveLength(0)
  } finally {
    sqlite.close()
  }
})

it("项目绑定的 Git 连接已被删除时 webhook 拒收 push（不留孤儿记录）", async () => {
  const { sqlite, db } = makeProject()
  try {
    const conn = addConnection(db)
    const { id } = db
      .insert(schema.projects)
      .values({
        name: "Test",
        slug: "test-deleted-conn",
        gitUrl: "https://gitlab.example.com/o/r.git",
        gitConnectionId: conn.id,
        platform: "gitlab",
        apiBaseUrl: "https://gitlab.example.com",
        webhookSecret: "test-secret",
        status: "active",
        createdAt: new Date().toISOString(),
      })
      .returning({ id: schema.projects.id })
      .get()

    // 删连接（外键 ON DELETE SET NULL → 项目的 git_connection_id 变 NULL）
    db.delete(schema.gitConnections).where(eq(schema.gitConnections.id, conn.id)).run()

    const res = await push(id)
    expect(res.status).toBe(403)
    expect(db.select().from(schema.reviewRecords).all()).toHaveLength(0)
    expect(db.select().from(schema.pushEvents).all()).toHaveLength(0)
  } finally {
    sqlite.close()
  }
})

it("项目未绑定任何 Git 连接时 webhook 拒收 push", async () => {
  const { sqlite, db } = makeProject()
  try {
    const { id } = db
      .insert(schema.projects)
      .values({
        name: "Test",
        slug: "test-no-conn",
        gitUrl: "https://gitlab.example.com/o/r.git",
        gitConnectionId: null,
        platform: "gitlab",
        apiBaseUrl: "https://gitlab.example.com",
        webhookSecret: "test-secret",
        status: "active",
        createdAt: new Date().toISOString(),
      })
      .returning({ id: schema.projects.id })
      .get()

    const res = await push(id)
    expect(res.status).toBe(403)
    expect(db.select().from(schema.reviewRecords).all()).toHaveLength(0)
    expect(db.select().from(schema.pushEvents).all()).toHaveLength(0)
  } finally {
    sqlite.close()
  }
})
