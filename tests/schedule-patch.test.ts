import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { beforeEach, afterEach, expect, it, vi } from "vitest"
import { getDb } from "@/db"
import * as schema from "@/db/schema"

vi.mock("@/db", () => ({ getDb: vi.fn() }))
vi.mock("@/lib/auth", () => {
  class AuthError extends Error {
    status: number
    constructor(message: string, status = 500) {
      super(message)
      this.status = status
    }
  }
  return {
    requireAdmin: vi.fn(async () => ({ id: 1, role: "admin" })),
    AuthError,
    nowIso: () => new Date().toISOString(),
  }
})
const syncMock = vi.fn(async (id: number) => Boolean(id))
vi.mock("@/lib/scheduled-review", () => ({
  SCHEDULE_SYNC_FAILED_WARNING: "定时任务同步失败，请稍后重试或查看服务器日志",
  toErrorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  isValidScheduleCron: (expr: string) => /^[\d*/,\- ]+$/.test(expr),
  syncProjectSchedule: (id: number) => syncMock(id),
  stopProjectSchedule: vi.fn(async () => {}),
}))

import { PATCH } from "@/app/api/projects/[id]/route"

let sqlite: Database.Database
let projectId: number
const createdAt = new Date().toISOString()

beforeEach(() => {
  sqlite = new Database(":memory:")
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: "./drizzle" })
  vi.mocked(getDb).mockReturnValue(db)
  syncMock.mockClear()
  projectId = db.insert(schema.projects).values({
    name: "Example",
    slug: "example",
    gitUrl: "https://example.invalid/project.git",
    scheduleCron: "0 2 * * *",
    scheduleBranch: "main",
    createdAt,
  }).returning().get().id
})

afterEach(() => {
  sqlite.close()
})

function patch(body: unknown) {
  return PATCH(
    new Request(`http://localhost/api/projects/${projectId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: String(projectId) }) },
  )
}

it("validates cron/branch when enabling schedule", async () => {
  let res = await patch({ scheduleEnabled: true, scheduleCron: null, scheduleBranch: "main" })
  expect(res.status).toBe(400)
  expect((await res.json()).error).toContain("cron")

  res = await patch({ scheduleEnabled: true, scheduleCron: "0 2 * * *", scheduleBranch: null })
  expect(res.status).toBe(400)
  expect((await res.json()).error).toContain("分支")

  res = await patch({ scheduleEnabled: true, scheduleCron: "bad cron", scheduleBranch: "main" })
  expect(res.status).toBe(400)
  expect((await res.json()).error).toContain("cron 表达式无效")

  res = await patch({ scheduleEnabled: true, scheduleCron: "0 2 * * *", scheduleBranch: "-bad" })
  expect(res.status).toBe(400)
  expect((await res.json()).error).toContain("审核分支名无效")

  // 关闭状态下允许保存无效草稿（先关掉定时审核不应被校验拦住）
  res = await patch({ scheduleEnabled: false, scheduleCron: "bad cron", scheduleBranch: "-bad" })
  expect(res.status).toBe(200)

  res = await patch({
    scheduleEnabled: true,
    scheduleCron: "0 3 * * *",
    scheduleBranch: "release/v1",
    reviewPrompt: "重点检查并发",
  })
  expect(res.status).toBe(200)
  const row = getDb().select().from(schema.projects).all()[0]
  expect(row).toMatchObject({
    scheduleEnabled: true,
    scheduleCron: "0 3 * * *",
    scheduleBranch: "release/v1",
    reviewPrompt: "重点检查并发",
  })
  expect(syncMock).toHaveBeenCalledWith(projectId)
  expect((await res.json()).scheduleWarning).toBeNull()
})

it("validates and normalizes defaultBranch on patch", async () => {
  let res = await patch({ defaultBranch: "-bad" })
  expect(res.status).toBe(400)
  expect((await res.json()).error).toContain("默认分支名无效")

  res = await patch({ defaultBranch: "a..b" })
  expect(res.status).toBe(400)
  expect((await res.json()).error).toContain("默认分支名无效")
  expect(getDb().select().from(schema.projects).all()[0].defaultBranch).toBeNull()

  res = await patch({ defaultBranch: "  release/v1  " })
  expect(res.status).toBe(200)
  expect(getDb().select().from(schema.projects).all()[0].defaultBranch).toBe("release/v1")

  res = await patch({ defaultBranch: "   " })
  expect(res.status).toBe(200)
  expect(getDb().select().from(schema.projects).all()[0].defaultBranch).toBeNull()

  res = await patch({ defaultBranch: "main" })
  expect(res.status).toBe(200)
  res = await patch({ defaultBranch: null })
  expect(res.status).toBe(200)
  expect(getDb().select().from(schema.projects).all()[0].defaultBranch).toBeNull()
})

it("skips queued auto records when auto review or schedule is disabled/changed", async () => {
  const db = getDb()
  const insert = (values: {
    triggerType: "push" | "schedule" | "manual_branch" | "retry" | "manual_commit"
    branch?: string
    status?: "queued" | "running" | "success" | "partial" | "failed" | "skipped"
    commitSha?: string
    toRef?: string
  }) =>
    db.insert(schema.reviewRecords).values({
      projectId,
      branch: "main",
      status: "queued",
      createdAt,
      ...values,
    }).returning().get()
  const schedule = insert({ triggerType: "schedule", commitSha: "a".repeat(40) })
  const push = insert({ triggerType: "push", toRef: "b".repeat(40) })
  const manual = insert({ triggerType: "manual_branch", toRef: "main" })

  let res = await patch({ codeReviewEnabled: false })
  expect(res.status).toBe(200)
  const rows = db.select().from(schema.reviewRecords).all()
  const byId = new Map(rows.map((r) => [r.id, r]))
  expect(byId.get(schedule.id)).toMatchObject({ status: "skipped", skipReason: "code_review_disabled" })
  expect(byId.get(push.id)).toMatchObject({ status: "skipped", skipReason: "code_review_disabled" })
  expect(byId.get(manual.id)).toMatchObject({ status: "queued" })

  // 重新开启自动审核后：关闭定时审核清理 queued schedule
  const s2 = insert({ triggerType: "schedule", commitSha: "c".repeat(40) })
  const s3 = insert({ triggerType: "schedule", commitSha: "d".repeat(40) })
  res = await patch({ codeReviewEnabled: true, scheduleEnabled: false })
  expect(res.status).toBe(200)
  const after = db.select().from(schema.reviewRecords).all()
  const byId2 = new Map(after.map((r) => [r.id, r]))
  expect(byId2.get(s2.id)).toMatchObject({ status: "skipped", skipReason: "schedule_disabled" })
  // 改分支也会清理旧 queued（此时 s3 已因上一步 scheduleEnabled=false 被标 schedule_disabled）
  expect(byId2.get(s3.id)?.status).toBe("skipped")

  const s4 = insert({ triggerType: "schedule", commitSha: "e".repeat(40) })
  res = await patch({ scheduleEnabled: true, scheduleBranch: "dev" })
  expect(res.status).toBe(200)
  const s4row = db.select().from(schema.reviewRecords).all().find((r) => r.id === s4.id)
  expect(s4row).toMatchObject({ status: "skipped", skipReason: "schedule_branch_changed" })
})

it("returns fixed scheduleWarning when sync fails (no raw error leak)", async () => {
  syncMock.mockRejectedValueOnce(new Error("boom secret path"))
  const res = await patch({ scheduleEnabled: true, scheduleCron: "0 2 * * *", scheduleBranch: "main" })
  expect(res.status).toBe(200)
  const data = await res.json()
  expect(data.scheduleWarning).toBe("定时任务同步失败，请稍后重试或查看服务器日志")
  expect(JSON.stringify(data)).not.toContain("boom")
})
