import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { getDb } from "@/db"
import * as schema from "@/db/schema"

process.env.CRED_MASTER_KEY = "test-master-key-for-schedule-tick"

vi.mock("@/db", () => ({ getDb: vi.fn() }))
vi.mock("@/lib/git-connections", () => ({
  resolveProjectCreds: () => ({
    status: "ok",
    connection: { enabled: true, usernameEnc: null, passwordEnc: null },
  }),
}))

import { runScheduledReview } from "@/lib/scheduled-review"

let sqlite: Database.Database
let remote: string
let repo: string
let projectId: number
const createdAt = new Date().toISOString()

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim()
}
function commit(cwd: string, file: string) {
  fs.writeFileSync(path.join(cwd, file), "value = 1\n")
  git(cwd, "add", file)
  git(cwd, "commit", "-qm", file)
  return git(cwd, "rev-parse", "HEAD")
}

beforeEach(() => {
  sqlite = new Database(":memory:")
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: "./drizzle" })
  vi.mocked(getDb).mockReturnValue(db)

  fs.mkdirSync(".test_assets", { recursive: true })
  remote = fs.mkdtempSync(path.resolve(".test_assets", "schedule-remote-")) + ".git"
  repo = fs.mkdtempSync(path.resolve(".test_assets", "schedule-local-"))
  execFileSync("git", ["init", "-q", "--bare", remote])
  git(repo, "init", "-qb", "main")
  git(repo, "config", "user.name", "Test")
  git(repo, "config", "user.email", "test@example.invalid")
  git(repo, "config", "commit.gpgsign", "false")
  const base = commit(repo, "base.ts")
  git(repo, "remote", "add", "origin", remote)
  git(repo, "push", "-q", "-u", "origin", "main")
  git(repo, "checkout", "-qb", "feature")
  commit(repo, "feature.ts")
  git(repo, "push", "-q", "-u", "origin", "feature")

  projectId = db.insert(schema.projects).values({
    name: "Example",
    slug: "example",
    gitUrl: remote,
    localPath: repo,
    defaultBranch: "main",
    scheduleEnabled: true,
    scheduleCron: "0 2 * * *",
    scheduleBranch: "feature",
    createdAt,
  }).returning().get().id
  expect(base).toMatch(/^[0-9a-f]{40}$/)
}, 30000)

afterEach(() => {
  sqlite.close()
  fs.rmSync(repo, { force: true, recursive: true })
  fs.rmSync(remote, { force: true, recursive: true })
})

it("enqueues a scheduled record, skips already-reviewed tip, and increments after success", async () => {
  const id1 = await runScheduledReview(projectId)
  expect(id1).not.toBeNull()
  const r1 = getDb().select().from(schema.reviewRecords).all()[0]
  expect(r1).toMatchObject({ triggerType: "schedule", status: "queued", branch: "feature", toRef: r1.commitSha })
  expect(r1.fromRef).toBeTruthy()
  expect(r1.fromRef).not.toBe(r1.toRef)

  // queued/running/success 均视为已审核：下一 tick 不再入队
  expect(await runScheduledReview(projectId)).toBeNull()
  expect(getDb().select().from(schema.reviewRecords).all()).toHaveLength(1)

  // 标记成功并推送新提交 -> 下一次从旧 tip 增量
  getDb().update(schema.reviewRecords).set({ status: "success" }).run()
  commit(repo, "next.ts")
  git(repo, "push", "-q", "origin", "feature")
  const id2 = await runScheduledReview(projectId)
  expect(id2).not.toBeNull()
  const r2 = getDb().select().from(schema.reviewRecords).all().find((r) => r.id === id2)!
  expect(r2.fromRef).toBe(r1.toRef)
  expect(r2.toRef).not.toBe(r1.toRef)
}, 30000)

it("skips tick when auto review is globally off or schedule disabled", async () => {
  getDb().update(schema.projects).set({ codeReviewEnabled: false }).run()
  expect(await runScheduledReview(projectId)).toBeNull()
  getDb().update(schema.projects).set({ codeReviewEnabled: true, scheduleEnabled: false }).run()
  expect(await runScheduledReview(projectId)).toBeNull()
  // 只关闭「接收 Webhook 推送」（status=disabled）不影响定时审核
  getDb().update(schema.projects).set({
    scheduleEnabled: true, status: "disabled",
  }).run()
  const id = await runScheduledReview(projectId)
  expect(id).not.toBeNull()
}, 30000)
