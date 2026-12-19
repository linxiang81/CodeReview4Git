import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { expect, it, vi } from "vitest"
import { getDb } from "@/db"
import * as schema from "@/db/schema"
import { POST } from "@/app/api/webhook/[projectId]/route"
import { encryptSecret } from "@/lib/crypto"

process.env.CRED_MASTER_KEY = "test-master-key-for-code-review-disabled"

vi.mock("@/db", () => ({ getDb: vi.fn() }))
vi.mock("@/lib/worker", () => ({ notifyWorker: vi.fn() }))

/**
 * 项目关闭代码审核开关后：webhook 仍校验签名并记录 push_event（投递审计），
 * 但不再创建审核记录、不唤醒 worker。
 */
function setup() {
  const sqlite = new Database(":memory:")
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: "./drizzle" })
  vi.mocked(getDb).mockReturnValue(db)
  const conn = db
    .insert(schema.gitConnections)
    .values({
      name: "连接",
      platform: "gitlab",
      apiBaseUrl: "https://gitlab.example.com",
      usernameEnc: encryptSecret("u"),
      passwordEnc: encryptSecret("p"),
      enabled: true,
      createdAt: new Date().toISOString(),
    })
    .returning({ id: schema.gitConnections.id })
    .get()
  return { sqlite, db, connId: conn.id }
}

async function push(projectId: number, secret = "test-secret") {
  return POST(
    new Request(`http://localhost/api/webhook/${projectId}?secret=${secret}`, {
      method: "POST",
      headers: { "X-Gitlab-Token": secret },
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

it("关闭代码审核的项目：webhook 记录 push_event 但不建审核记录", async () => {
  const { sqlite, db, connId } = setup()
  try {
    const { id } = db
      .insert(schema.projects)
      .values({
        name: "Test",
        slug: "test-review-disabled",
        gitUrl: "https://gitlab.example.com/o/r.git",
        gitConnectionId: connId,
        platform: "gitlab",
        apiBaseUrl: "https://gitlab.example.com",
        webhookSecret: "test-secret",
        status: "active",
        codeReviewEnabled: false,
        createdAt: new Date().toISOString(),
      })
      .returning({ id: schema.projects.id })
      .get()

    const res = await push(id)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, ignored: "code_review_disabled" })
    expect(db.select().from(schema.pushEvents).all()).toHaveLength(1)
    expect(db.select().from(schema.reviewRecords).all()).toHaveLength(0)
  } finally {
    sqlite.close()
  }
})

it("默认开启代码审核的新项目：webhook 正常入队审核", async () => {
  const { sqlite, db, connId } = setup()
  try {
    const { id } = db
      .insert(schema.projects)
      .values({
        name: "Test",
        slug: "test-review-default-on",
        gitUrl: "https://gitlab.example.com/o/r.git",
        gitConnectionId: connId,
        platform: "gitlab",
        apiBaseUrl: "https://gitlab.example.com",
        webhookSecret: "test-secret",
        status: "active",
        createdAt: new Date().toISOString(),
      })
      .returning({ id: schema.projects.id, codeReviewEnabled: schema.projects.codeReviewEnabled })
      .get()
    expect(db.select().from(schema.projects).all()[0].codeReviewEnabled).toBe(true)

    const res = await push(id)
    expect(res.status).toBe(202)
    expect(db.select().from(schema.reviewRecords).all()).toHaveLength(1)
  } finally {
    sqlite.close()
  }
})

it("关闭代码审核的项目：secret 错误仍返回 403", async () => {
  const { sqlite, db, connId } = setup()
  try {
    const { id } = db
      .insert(schema.projects)
      .values({
        name: "Test",
        slug: "test-review-disabled-bad-secret",
        gitUrl: "https://gitlab.example.com/o/r.git",
        gitConnectionId: connId,
        platform: "gitlab",
        apiBaseUrl: "https://gitlab.example.com",
        webhookSecret: "test-secret",
        status: "active",
        codeReviewEnabled: false,
        createdAt: new Date().toISOString(),
      })
      .returning({ id: schema.projects.id })
      .get()

    const res = await push(id, "wrong-secret")
    expect(res.status).toBe(403)
    expect(db.select().from(schema.pushEvents).all()).toHaveLength(0)
  } finally {
    sqlite.close()
  }
})
