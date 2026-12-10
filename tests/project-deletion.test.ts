import { describe, it, expect, beforeEach, afterAll, vi } from "vitest"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import fs from "node:fs"
import path from "node:path"
import { eq } from "drizzle-orm"
import * as schema from "@/db/schema"
import { encryptSecret } from "@/lib/crypto"
import { archiveProject, projectHasHistory, purgeProject } from "@/lib/project-deletion"

// 平台 webhook 调用要出网，测试里换成假实现（否则会真去解析 example.invalid）
const { unregisterWebhookMock } = vi.hoisted(() => ({
  unregisterWebhookMock: vi.fn(async (_project: { gitConnectionId: number | null }) => ({
    ok: true,
    message: "webhook 已注销",
  })),
}))
vi.mock("@/lib/platforms", () => ({
  unregisterWebhook: unregisterWebhookMock,
  syncWebhookForProject: vi.fn(async () => ({ ok: true, message: "webhook 已注册" })),
}))

/**
 * 归档式删除的回归测试。
 *
 * 关键约束（实测）：review_records.project_id / push_events.project_id
 * → projects(id) 的外键是 ON DELETE NO ACTION，所以「保留历史审核结果」
 * 必须靠保留一行标记 deleted_at 的项目记录来撑住外键。
 *
 * 建表用仓库里真实的迁移 SQL（与生产结构保持一致），
 * 避免手写 DDL 与 schema.ts 漂移。
 */
process.env.CRED_MASTER_KEY = "test-master-key-for-project-deletion"

const sqlite = new Database(":memory:")
sqlite.pragma("foreign_keys = ON")
const db = drizzle(sqlite, { schema })

function applyMigrations() {
  const dir = path.join(process.cwd(), "drizzle")
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const sql = fs.readFileSync(path.join(dir, f), "utf-8")
    for (const stmt of sql.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim()
      if (trimmed) sqlite.exec(trimmed)
    }
  }
}
applyMigrations()

function resetTables() {
  sqlite.exec(
    "DELETE FROM project_notify_configs; DELETE FROM review_records; DELETE FROM push_events; DELETE FROM projects; DELETE FROM git_connections;",
  )
}

/** 建一条 Git 连接（凭据加密存储，与生产一致） */
function addConnection(overrides: Partial<typeof schema.gitConnections.$inferInsert> = {}): number {
  const r = db
    .insert(schema.gitConnections)
    .values({
      name: `conn-${Math.random().toString(36).slice(2, 8)}`,
      platform: "gitea",
      apiBaseUrl: "https://example.invalid",
      usernameEnc: encryptSecret("user"),
      passwordEnc: encryptSecret("pass"),
      enabled: true,
      createdAt: new Date().toISOString(),
      ...overrides,
    })
    .run()
  return Number(r.lastInsertRowid)
}

function addProject(overrides: Partial<typeof schema.projects.$inferInsert> = {}): number {
  const connectionId = addConnection()
  const r = db
    .insert(schema.projects)
    .values({
      name: "P",
      slug: `p-${Math.random().toString(36).slice(2, 8)}`,
      gitUrl: "https://example.invalid/p.git",
      gitConnectionId: connectionId,
      platform: "gitea",
      apiBaseUrl: "https://example.invalid",
      status: "active",
      webhookSecret: "secret-1",
      webhookPlatformId: 42,
      llmConfigId: null,
      localPath: null,
      createdAt: new Date().toISOString(),
      ...overrides,
    })
    .run()
  return Number(r.lastInsertRowid)
}

function addReview(projectId: number, status: "queued" | "success" = "success"): number {
  const r = db
    .insert(schema.reviewRecords)
    .values({
      projectId,
      triggerType: "push",
      status,
      createdAt: new Date().toISOString(),
    })
    .run()
  return Number(r.lastInsertRowid)
}

function addPushEvent(projectId: number): number {
  const r = db
    .insert(schema.pushEvents)
    .values({
      projectId,
      branch: "main",
      beforeSha: "a".repeat(40),
      afterSha: "b".repeat(40),
      receivedAt: new Date().toISOString(),
    })
    .run()
  return Number(r.lastInsertRowid)
}

function getProject(id: number) {
  return db.select().from(schema.projects).where(eq(schema.projects.id, id)).get()
}

describe("归档式删除", () => {
  beforeEach(() => {
    resetTables()
  })
  afterAll(() => {
    sqlite.close()
  })

  it("有历史 → 归档：审核记录与推送事件保留，凭据清空，项目标记已删除", async () => {
    const pid = addProject()
    const rid = addReview(pid)
    addPushEvent(pid)

    const result = await archiveProject(pid, db)

    expect(result.archived).toBe(true)
    // 历史全在
    expect(db.select().from(schema.reviewRecords).all()).toHaveLength(1)
    expect(db.select().from(schema.pushEvents).all()).toHaveLength(1)
    // 项目行还在，但已标记归档
    const p = getProject(pid)!
    expect(p.deletedAt).toBeTruthy()
    expect(p.status).toBe("disabled")
    // Git 连接解绑（凭据只存在连接表里），本地路径清空
    expect(p.gitConnectionId).toBeNull()
    expect(p.webhookSecret).toBeNull()
    expect(p.llmConfigId).toBeNull()
    expect(p.localPath).toBeNull()
    // 审核记录仍能 join 到项目（外键完好）
    const joined = sqlite
      .prepare("select count(*) c from review_records r inner join projects p on r.project_id = p.id")
      .get() as { c: number }
    expect(joined.c).toBe(1)
    expect(rid).toBeGreaterThan(0)
  })

  it("有历史 → 归档：通知绑定被解绑", async () => {
    const pid = addProject()
    db.insert(schema.notificationConfigs)
      .values({
        name: "n",
        platform: "dingtalk",
        webhookUrlEnc: encryptSecret("https://oapi.dingtalk.com/robot/send?access_token=x"),
        createdAt: new Date().toISOString(),
      })
      .run()
    const cfgId = db.select().from(schema.notificationConfigs).all()[0].id
    db.insert(schema.projectNotifyConfigs).values({ projectId: pid, configId: cfgId }).run()

    await archiveProject(pid, db)

    expect(db.select().from(schema.projectNotifyConfigs).all()).toHaveLength(0)
  })

  it("有历史 → 归档：队列中的记录标为 skipped（避免 worker 拿 null 路径标失败）", async () => {
    const pid = addProject()
    const queuedId = addReview(pid, "queued")

    await archiveProject(pid, db)

    const rec = db.select().from(schema.reviewRecords).where(eq(schema.reviewRecords.id, queuedId)).get()!
    expect(rec.status).toBe("skipped")
    expect(rec.skipReason).toBe("project_deleted")
  })

  it("无历史 → 物理删除：项目行不留归档痕迹（slug 立即释放）", async () => {
    const pid = addProject()

    const result = await archiveProject(pid, db)

    expect(result.archived).toBe(false)
    expect(getProject(pid)).toBeUndefined()
    expect(db.select().from(schema.reviewRecords).all()).toHaveLength(0)
  })

  it("只有推送事件也算有历史（保留归档行）", async () => {
    const pid = addProject()
    addPushEvent(pid)

    expect(projectHasHistory(pid, db)).toBe(true)
    const result = await archiveProject(pid, db)
    expect(result.archived).toBe(true)
    expect(getProject(pid)?.deletedAt).toBeTruthy()
  })

  it("purge：项目行 + 审核记录 + 推送事件一并消失", () => {
    const pid = addProject()
    addReview(pid)
    addPushEvent(pid)

    const result = purgeProject(pid, db)

    expect(result.removedReviewIds).toHaveLength(1)
    expect(getProject(pid)).toBeUndefined()
    expect(db.select().from(schema.reviewRecords).all()).toHaveLength(0)
    expect(db.select().from(schema.pushEvents).all()).toHaveLength(0)
  })

  it("无历史 → 物理删除：仍然先注销平台 webhook（项目行删掉后就注销不掉了）", async () => {
    unregisterWebhookMock.mockClear()
    const pid = addProject()

    const result = await archiveProject(pid, db)

    expect(result.archived).toBe(false)
    expect(unregisterWebhookMock).toHaveBeenCalledTimes(1)
    // 注销用的还是删除前的连接（解绑连接在注销之后）
    const arg = unregisterWebhookMock.mock.calls[0][0] as { gitConnectionId: number | null }
    expect(arg.gitConnectionId).toBeTruthy()
  })

  it("删除会清掉本地克隆目录（有无历史都清）", async () => {
    const dir = path.join(
      process.cwd(),
      ".test_assets",
      "project-deletion-test",
      `clone-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    )
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, "keep.txt"), "x")

    // 有历史 → 归档
    const pidWithHistory = addProject({ localPath: dir })
    addReview(pidWithHistory)
    await archiveProject(pidWithHistory, db)
    expect(fs.existsSync(dir)).toBe(false)

    // 无历史 → 物理删
    const dir2 = path.join(
      process.cwd(),
      ".test_assets",
      "project-deletion-test",
      `clone2-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    )
    fs.mkdirSync(dir2, { recursive: true })
    const pidNoHistory = addProject({ localPath: dir2 })
    await archiveProject(pidNoHistory, db)
    expect(fs.existsSync(dir2)).toBe(false)
  })

  it("归档已归档的项目会报错（不重复处理）", async () => {
    const pid = addProject()
    addReview(pid)
    await archiveProject(pid, db)

    await expect(archiveProject(pid, db)).rejects.toThrow(/项目已删除/)
  })
})