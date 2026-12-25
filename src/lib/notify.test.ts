import { describe, it, expect, beforeEach, afterAll, vi } from "vitest"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import fs from "node:fs"
import path from "node:path"
import * as schema from "@/db/schema"
import { encryptSecret } from "@/lib/crypto"

// 测试用固定主密钥，保证加解密可复现
process.env.CRED_MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

// getBaseUrl 内部走全局 getDb()；单测用内存库，固定 baseUrl 避免依赖本地 data/app.db
vi.mock("@/lib/settings", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/settings")>(),
  getBaseUrl: () => "http://localhost:37031",
}))

const sqlite = new Database(":memory:")
sqlite.pragma("foreign_keys = ON")
const db = drizzle(sqlite, { schema })

/** 用仓库里真实的迁移 SQL 建表（与生产结构保持一致） */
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
    "DELETE FROM project_notify_configs; DELETE FROM system_notify_configs; DELETE FROM notification_configs; DELETE FROM review_records; DELETE FROM projects;",
  )
}

function addProject(name: string): number {
  const r = db
    .insert(schema.projects)
    .values({
      name,
      slug: `slug-${name}-${Math.random().toString(36).slice(2, 8)}`,
      gitUrl: `https://example.com/${name}.git`,
      platform: "gitea",
      status: "active",
      createdAt: new Date().toISOString(),
    })
    .run()
  return Number(r.lastInsertRowid)
}

function addConfig(opts: {
  name: string
  platform?: "dingtalk" | "feishu"
  url: string
  enabled?: boolean
}): number {
  const r = db
    .insert(schema.notificationConfigs)
    .values({
      name: opts.name,
      platform: opts.platform ?? "dingtalk",
      webhookUrlEnc: encryptSecret(opts.url),
      secretEnc: null,
      enabled: opts.enabled ?? true,
      createdAt: new Date().toISOString(),
    })
    .run()
  return Number(r.lastInsertRowid)
}

function addReview(projectId: number): number {
  const now = new Date().toISOString()
  const r = db
    .insert(schema.reviewRecords)
    .values({
      projectId,
      triggerType: "push",
      fromRef: "a",
      toRef: "b",
      branch: "main",
      mainAuthorName: "验证员",
      mainAuthorEmail: "verify@example.com",
      status: "success",
      commentsCount: 3,
      commitCount: 2,
      createdAt: now,
      startedAt: now,
      finishedAt: now,
    })
    .run()
  return Number(r.lastInsertRowid)
}

type FetchCall = { url: string; body: Record<string, unknown> | null }

/** 取请求体里的字符串字段（未知结构下安全取值） */
function bodyStr(call: FetchCall, key: string): string {
  const v = call.body?.[key]
  return typeof v === "string" ? v : ""
}

/** 取请求体里的嵌套对象里的字符串字段，如 body.markdown.title */
function bodyNestedStr(call: FetchCall, key: string, sub: string): string {
  const v = call.body?.[key]
  if (typeof v !== "object" || v === null) return ""
  const inner = (v as Record<string, unknown>)[sub]
  return typeof inner === "string" ? inner : ""
}

let calls: FetchCall[] = []

beforeEach(() => {
  resetTables()
  calls = []
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    const raw = typeof init?.body === "string" ? init.body : null
    calls.push({
      url: String(url),
      body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null,
    })
    return new Response(JSON.stringify({ errcode: 0, errmsg: "ok", code: 0, msg: "success" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })
  })
})

afterAll(() => {
  vi.unstubAllGlobals()
  sqlite.close()
})

describe("sendReviewNotification", () => {
  it("sends nothing when the project has no notification config bound", async () => {
    const projectId = addProject("p1")
    const recordId = addReview(projectId)
    const { sendReviewNotification } = await import("./notify")
    const results = await sendReviewNotification(recordId, db)
    expect(results).toEqual([])
    expect(calls).toHaveLength(0)
  })

  it("sends to the platform of the bound config", async () => {
    const projectId = addProject("p1")
    const cfg = addConfig({ name: "钉钉", url: "https://oapi.dingtalk.com/robot/send?access_token=abc" })
    db.insert(schema.projectNotifyConfigs).values({ projectId, configId: cfg }).run()
    const recordId = addReview(projectId)
    const { sendReviewNotification } = await import("./notify")
    const results = await sendReviewNotification(recordId, db)
    expect(results).toHaveLength(1)
    expect(results[0].ok).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toContain("oapi.dingtalk.com")
    expect(bodyStr(calls[0], "msgtype")).toBe("markdown")
    expect(bodyNestedStr(calls[0], "markdown", "title")).toContain("p1")
  })

  it("fans out to every bound config across platforms", async () => {
    const projectId = addProject("p1")
    const ding = addConfig({
      name: "钉钉",
      url: "https://oapi.dingtalk.com/robot/send?access_token=abc",
    })
    const feishu = addConfig({
      name: "飞书",
      platform: "feishu",
      url: "https://open.feishu.cn/open-apis/bot/v2/hook/xyz",
    })
    db.insert(schema.projectNotifyConfigs).values([
      { projectId, configId: ding },
      { projectId, configId: feishu },
    ]).run()
    const recordId = addReview(projectId)
    const { sendReviewNotification } = await import("./notify")
    const results = await sendReviewNotification(recordId, db)
    expect(results).toHaveLength(2)
    expect(calls).toHaveLength(2)
    const dingCall = calls.find((c) => c.url.includes("dingtalk"))!
    const feishuCall = calls.find((c) => c.url.includes("feishu"))!
    expect(bodyStr(dingCall, "msgtype")).toBe("markdown")
    expect(bodyStr(feishuCall, "msg_type")).toBe("text")
  })

  it("includes comments stats and partial hint for partial records", async () => {
    const projectId = addProject("p-partial")
    const cfg = addConfig({ name: "钉钉", url: "https://oapi.dingtalk.com/robot/send?access_token=abc" })
    db.insert(schema.projectNotifyConfigs).values({ projectId, configId: cfg }).run()
    const now = new Date().toISOString()
    const r = db.insert(schema.reviewRecords).values({
      projectId,
      triggerType: "push",
      toRef: "b",
      branch: "main",
      status: "partial",
      errorMessage: "部分文件审核失败：2/17（provider）",
      commentsCount: 5,
      severityCounts: JSON.stringify({ high: 1 }),
      categoryCounts: JSON.stringify({ bug: 1 }),
      createdAt: now,
    }).run()
    const { sendReviewNotification } = await import("./notify")
    const results = await sendReviewNotification(Number(r.lastInsertRowid), db)
    expect(results).toHaveLength(1)
    const md = bodyNestedStr(calls[0], "markdown", "text")
    expect(md).toContain("⚠️ 部分完成")
    expect(md).toContain("**评论数**: 5")
    expect(md).toContain("**提示**: 部分文件审核失败：2/17（provider）")
  })

  it("skips disabled configs", async () => {
    const projectId = addProject("p1")
    const on = addConfig({ name: "启用", url: "https://oapi.dingtalk.com/robot/send?access_token=abc" })
    const off = addConfig({
      name: "停用",
      url: "https://oapi.dingtalk.com/robot/send?access_token=def",
      enabled: false,
    })
    db.insert(schema.projectNotifyConfigs).values([
      { projectId, configId: on },
      { projectId, configId: off },
    ]).run()
    const recordId = addReview(projectId)
    const { sendReviewNotification } = await import("./notify")
    const results = await sendReviewNotification(recordId, db)
    expect(results).toHaveLength(1)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toContain("access_token=abc")
  })
})

describe("sendSystemNotification", () => {
  it("sends to the configs bound to the report scope only", async () => {
    const report = addConfig({
      name: "周报",
      url: "https://oapi.dingtalk.com/robot/send?access_token=report",
    })
    const alert = addConfig({
      name: "告警",
      platform: "feishu",
      url: "https://open.feishu.cn/open-apis/bot/v2/hook/alert",
    })
    db.insert(schema.systemNotifyConfigs).values([
      { scope: "report", configId: report },
      { scope: "alert", configId: alert },
    ]).run()
    const { sendSystemNotification } = await import("./notify")
    const results = await sendSystemNotification("report", "周报标题", "**md**", "md", db)
    expect(results).toHaveLength(1)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toContain("access_token=report")
  })

  it("sends to the alert scope independently", async () => {
    const alert = addConfig({
      name: "告警",
      platform: "feishu",
      url: "https://open.feishu.cn/open-apis/bot/v2/hook/alert",
    })
    db.insert(schema.systemNotifyConfigs).values({ scope: "alert", configId: alert }).run()
    const { sendSystemNotification } = await import("./notify")
    const results = await sendSystemNotification("alert", "LLM 失效告警", "**md**", "md", db)
    expect(results).toHaveLength(1)
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toContain("feishu")
  })

  it("sends nothing when the scope has no config bound", async () => {
    const { sendSystemNotification } = await import("./notify")
    const results = await sendSystemNotification("report", "周报标题", "**md**", "md", db)
    expect(results).toEqual([])
    expect(calls).toHaveLength(0)
  })
})
