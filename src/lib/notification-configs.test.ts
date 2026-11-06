import { describe, it, expect, beforeEach, afterAll } from "vitest"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { eq } from "drizzle-orm"
import fs from "node:fs"
import path from "node:path"
import * as schema from "@/db/schema"
import { encryptSecret } from "@/lib/crypto"
import {
  findMissingConfigIds,
  getProjectNotifyConfigIds,
  getSystemNotifyConfigIds,
  isNotifyConfigInUse,
  listEnabledProjectNotifyConfigs,
  listEnabledSystemNotifyConfigs,
  listProjectNotifyConfigs,
  listSystemNotifyConfigs,
  maskWebhookUrl,
  previewWebhookUrl,
  resolveNotifyConfig,
  setProjectNotifyConfigs,
  setSystemNotifyConfigs,
} from "./notification-configs"

// 测试用固定主密钥，保证加解密可复现
process.env.CRED_MASTER_KEY = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

const sqlite = new Database(":memory:")
sqlite.pragma("foreign_keys = ON")
const db = drizzle(sqlite, { schema })

/**
 * 用仓库里真实的迁移 SQL 建表（与生产结构保持一致，
 * 避免手写 DDL 与 schema.ts 漂移）。
 */
function applyMigrations() {
  const dir = path.join(process.cwd(), "drizzle")
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
  for (const f of files) {
    const sql = fs.readFileSync(path.join(dir, f), "utf-8")
    for (const stmt of sql.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim()
      if (!trimmed) continue
      sqlite.exec(trimmed)
    }
  }
}

applyMigrations()

function resetTables() {
  sqlite.exec(
    "DELETE FROM project_notify_configs; DELETE FROM system_notify_configs; DELETE FROM notification_configs; DELETE FROM projects;",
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
      authType: "https",
      status: "active",
      createdAt: new Date().toISOString(),
    })
    .run()
  return Number(r.lastInsertRowid)
}

function addConfig(opts: {
  name: string
  platform?: "dingtalk" | "feishu"
  url?: string
  secret?: string | null
  enabled?: boolean
}): number {
  const r = db
    .insert(schema.notificationConfigs)
    .values({
      name: opts.name,
      platform: opts.platform ?? "dingtalk",
      webhookUrlEnc: encryptSecret(opts.url ?? "https://oapi.dingtalk.com/robot/send?access_token=test-token"),
      secretEnc: opts.secret ? encryptSecret(opts.secret) : null,
      enabled: opts.enabled ?? true,
      createdAt: new Date().toISOString(),
    })
    .run()
  return Number(r.lastInsertRowid)
}

beforeEach(() => {
  resetTables()
})

afterAll(() => {
  sqlite.close()
})

describe("maskWebhookUrl", () => {
  it("keeps only the host", () => {
    expect(maskWebhookUrl("https://oapi.dingtalk.com/robot/send?access_token=test-token")).toBe(
      "oapi.dingtalk.com",
    )
  })

  it("keeps only the host for feishu-style path tokens", () => {
    expect(maskWebhookUrl("https://open.feishu.cn/open-apis/bot/v2/hook/test-token")).toBe(
      "open.feishu.cn",
    )
  })

  it("never leaks any part of the token", () => {
    const out = maskWebhookUrl("https://oapi.dingtalk.com/robot/send?access_token=supersecrettoken")
    expect(out).not.toContain("supersecrettoken")
    expect(out).not.toContain("access_token")
    expect(out).not.toContain("robot/send")
  })

  it("returns a placeholder for unparsable input", () => {
    expect(maskWebhookUrl("not-a-url")).toBe("(地址无法解析)")
  })
})

describe("resolveNotifyConfig", () => {
  it("decrypts webhook url and secret", () => {
    const id = addConfig({ name: "钉钉群", secret: "sign-secret" })
    const resolved = resolveNotifyConfig(id, db)
    expect(resolved).not.toBeNull()
    expect(resolved!.platform).toBe("dingtalk")
    expect(resolved!.webhookUrl).toContain("access_token=")
    expect(resolved!.secret).toBe("sign-secret")
  })

  it("returns null for a missing config", () => {
    expect(resolveNotifyConfig(9999, db)).toBeNull()
  })

  it("returns null (without throwing) when the ciphertext is corrupted", () => {
    const id = addConfig({ name: "坏数据" })
    db.update(schema.notificationConfigs)
      .set({ webhookUrlEnc: "not-valid-ciphertext" })
      .where(eq(schema.notificationConfigs.id, id))
      .run()
    expect(() => resolveNotifyConfig(id, db)).not.toThrow()
    expect(resolveNotifyConfig(id, db)).toBeNull()
  })

  it("exposes a masked preview without echoing the raw url", () => {
    const id = addConfig({ name: "预览", url: "https://oapi.dingtalk.com/robot/send?access_token=xyz999" })
    const row = db.select().from(schema.notificationConfigs).where(eq(schema.notificationConfigs.id, id)).get()
    const preview = previewWebhookUrl(row!.webhookUrlEnc)
    expect(preview).toBe("oapi.dingtalk.com")
    expect(preview).not.toContain("access_token")
    expect(preview).not.toContain("xyz999")
  })
})

describe("setProjectNotifyConfigs", () => {
  it("replaces the whole binding set", () => {
    const projectId = addProject("p1")
    const a = addConfig({ name: "A" })
    const b = addConfig({ name: "B" })
    const c = addConfig({ name: "C" })

    setProjectNotifyConfigs(projectId, [a, b], db)
    expect(getProjectNotifyConfigIds(projectId, db)).toEqual([a, b])

    setProjectNotifyConfigs(projectId, [b, c], db)
    expect(getProjectNotifyConfigIds(projectId, db)).toEqual([b, c])
  })

  it("treats an empty array as no notification", () => {
    const projectId = addProject("p1")
    const a = addConfig({ name: "A" })
    setProjectNotifyConfigs(projectId, [a], db)
    setProjectNotifyConfigs(projectId, [], db)
    expect(getProjectNotifyConfigIds(projectId, db)).toEqual([])
    expect(listProjectNotifyConfigs(projectId, db)).toEqual([])
  })

  it("deduplicates repeated ids", () => {
    const projectId = addProject("p1")
    const a = addConfig({ name: "A" })
    setProjectNotifyConfigs(projectId, [a, a, a], db)
    expect(getProjectNotifyConfigIds(projectId, db)).toEqual([a])
  })
})

describe("setSystemNotifyConfigs", () => {
  it("keeps report and alert scopes independent", () => {
    const report = addConfig({ name: "周报用" })
    const alert = addConfig({ name: "告警用" })

    setSystemNotifyConfigs("report", [report], db)
    setSystemNotifyConfigs("alert", [alert], db)

    expect(getSystemNotifyConfigIds("report", db)).toEqual([report])
    expect(getSystemNotifyConfigIds("alert", db)).toEqual([alert])
  })

  it("replaces only the given scope", () => {
    const a = addConfig({ name: "A" })
    const b = addConfig({ name: "B" })
    setSystemNotifyConfigs("report", [a, b], db)
    setSystemNotifyConfigs("report", [a], db)
    expect(getSystemNotifyConfigIds("report", db)).toEqual([a])
  })

  it("treats an empty array as no push", () => {
    const a = addConfig({ name: "A" })
    setSystemNotifyConfigs("report", [a], db)
    setSystemNotifyConfigs("report", [], db)
    expect(listSystemNotifyConfigs("report", db)).toEqual([])
  })
})

describe("enabled filtering", () => {
  it("lists disabled configs for UI but excludes them from the send list", () => {
    const projectId = addProject("p1")
    const on = addConfig({ name: "启用" })
    const off = addConfig({ name: "停用", enabled: false })
    setProjectNotifyConfigs(projectId, [on, off], db)

    expect(listProjectNotifyConfigs(projectId, db).map((c) => c.id)).toEqual([on, off])
    expect(listEnabledProjectNotifyConfigs(projectId, db).map((c) => c.id)).toEqual([on])
  })

  it("applies the same rule to system scopes", () => {
    const on = addConfig({ name: "启用" })
    const off = addConfig({ name: "停用", enabled: false })
    setSystemNotifyConfigs("report", [on, off], db)
    expect(listSystemNotifyConfigs("report", db).map((c) => c.id)).toEqual([on, off])
    expect(listEnabledSystemNotifyConfigs("report", db).map((c) => c.id)).toEqual([on])
  })
})

describe("isNotifyConfigInUse", () => {
  it("detects project references", () => {
    const projectId = addProject("p1")
    const a = addConfig({ name: "A" })
    expect(isNotifyConfigInUse(a, db)).toBe(false)
    setProjectNotifyConfigs(projectId, [a], db)
    expect(isNotifyConfigInUse(a, db)).toBe(true)
  })

  it("detects system references", () => {
    const a = addConfig({ name: "A" })
    setSystemNotifyConfigs("alert", [a], db)
    expect(isNotifyConfigInUse(a, db)).toBe(true)
  })
})

describe("findMissingConfigIds", () => {
  it("reports ids that do not exist", () => {
    const a = addConfig({ name: "A" })
    expect(findMissingConfigIds([a, 9999], db)).toEqual([9999])
  })

  it("returns an empty array for an empty input", () => {
    expect(findMissingConfigIds([], db)).toEqual([])
  })
})
