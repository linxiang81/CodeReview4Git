import { describe, it, expect, beforeEach, afterAll } from "vitest"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import fs from "node:fs"
import path from "node:path"
import { eq } from "drizzle-orm"
import * as schema from "@/db/schema"
import { encryptSecret } from "@/lib/crypto"
import {
  activeProjectsOf,
  archivedProjectsOf,
  hostOf,
  listConnections,
  matchingConnectionIds,
  previewPassword,
  resolveCreds,
  resolveProjectCreds,
} from "@/lib/git-connections"

process.env.CRED_MASTER_KEY = "test-master-key-for-git-connections"

const sqlite = new Database(":memory:")
sqlite.pragma("foreign_keys = ON")
const db = drizzle(sqlite, { schema })

/** 建表用仓库里真实的迁移 SQL（与生产结构保持一致） */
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

function addConnection(overrides: Partial<typeof schema.gitConnections.$inferInsert> = {}): number {
  const r = db
    .insert(schema.gitConnections)
    .values({
      name: `conn-${Math.random().toString(36).slice(2, 8)}`,
      platform: "gitea",
      apiBaseUrl: "https://git.example.com",
      usernameEnc: encryptSecret("user"),
      passwordEnc: encryptSecret("pass"),
      enabled: true,
      createdAt: new Date().toISOString(),
      ...overrides,
    })
    .run()
  return Number(r.lastInsertRowid)
}

describe("hostOf", () => {
  it("取 host，剥掉 userinfo", () => {
    expect(hostOf("https://git.example.com/o/r.git")).toBe("git.example.com")
    expect(hostOf("https://user:pw@git.example.com/o/r.git")).toBe("git.example.com")
  })

  it("端口参与比较", () => {
    expect(hostOf("http://192.0.2.243:8833/l/r")).toBe("192.0.2.243:8833")
    expect(hostOf("http://192.0.2.243/l/r")).toBe("192.0.2.243")
  })

  it("大小写归一", () => {
    expect(hostOf("https://Git.Example.COM/o/r.git")).toBe("git.example.com")
  })

  it("非法 URL 返回 null", () => {
    expect(hostOf("not a url")).toBeNull()
    expect(hostOf("")).toBeNull()
    expect(hostOf("git@host:o/r.git")).toBeNull()
  })
})

describe("matchingConnectionIds", () => {
  const conns = [
    { id: 1, apiBaseUrl: "https://git.example.com" },
    { id: 2, apiBaseUrl: "http://git.example.com:3033" },
    { id: 3, apiBaseUrl: "https://other.example.com" },
  ]

  it("host 完全一致才命中", () => {
    expect(matchingConnectionIds("https://git.example.com/o/r.git", conns)).toEqual([1])
  })

  it("端口不同不命中", () => {
    expect(matchingConnectionIds("http://git.example.com:3033/o/r.git", conns)).toEqual([2])
  })

  it("同 host 多条连接 → 返回多个（调用方不得自动选）", () => {
    const dup = [...conns, { id: 4, apiBaseUrl: "https://git.example.com" }]
    expect(matchingConnectionIds("https://git.example.com/o/r.git", dup)).toEqual([1, 4])
  })

  it("无命中返回空数组", () => {
    expect(matchingConnectionIds("https://nope.example.com/o/r.git", conns)).toEqual([])
  })

  it("非法仓库地址返回空数组", () => {
    expect(matchingConnectionIds("not a url", conns)).toEqual([])
  })
})

describe("凭据解密与脱敏", () => {
  beforeEach(() => {
    resetTables()
  })

  it("resolveCreds 解出用户名与密码", () => {
    const id = addConnection({ usernameEnc: encryptSecret("alice"), passwordEnc: encryptSecret("tok") })
    const row = db.select().from(schema.gitConnections).where(eq(schema.gitConnections.id, id)).get()!
    expect(resolveCreds(row)).toEqual({ username: "alice", password: "tok" })
  })

  it("用户名可为空", () => {
    const id = addConnection({ usernameEnc: null, passwordEnc: encryptSecret("tok") })
    const row = db.select().from(schema.gitConnections).where(eq(schema.gitConnections.id, id)).get()!
    expect(resolveCreds(row)).toEqual({ username: null, password: "tok" })
  })

  it("解密失败返回 null（不抛错，避免单条坏数据阻断整批）", () => {
    const id = addConnection({ passwordEnc: "not-base64-garbage" })
    const row = db.select().from(schema.gitConnections).where(eq(schema.gitConnections.id, id)).get()!
    expect(resolveCreds(row)).toBeNull()
  })

  it("previewPassword 只给尾部 6 位，不回显原文", () => {
    const id = addConnection({ passwordEnc: encryptSecret("supersecrettoken") })
    const row = db.select().from(schema.gitConnections).where(eq(schema.gitConnections.id, id)).get()!
    const preview = previewPassword(row.passwordEnc)
    expect(preview).not.toContain("supersecrettoken")
    expect(preview.endsWith("token")).toBe(true)
  })

  it("previewPassword 解密失败返回占位说明", () => {
    expect(previewPassword("garbage")).toBe("(解密失败)")
  })
})

describe("listConnections 引用数统计", () => {
  beforeEach(() => {
    resetTables()
  })

  it("active 与 archived 项目分别计数", () => {
    const cid = addConnection()
    const mk = (deleted: boolean) => {
      const r = db
        .insert(schema.projects)
        .values({
          name: "P",
          slug: `p-${Math.random().toString(36).slice(2, 8)}`,
          gitUrl: "https://git.example.com/o/r.git",
          gitConnectionId: cid,
          platform: "gitea",
          apiBaseUrl: "https://git.example.com",
          status: "active",
          deletedAt: deleted ? new Date().toISOString() : null,
          createdAt: new Date().toISOString(),
        })
        .run()
      return Number(r.lastInsertRowid)
    }
    mk(false)
    mk(false)
    mk(true)

    const list = listConnections(db)
    expect(list).toHaveLength(1)
    expect(list[0].activeProjectCount).toBe(2)
    expect(list[0].archivedProjectCount).toBe(1)
  })

  it("无引用时计数为 0", () => {
    addConnection()
    const list = listConnections(db)
    expect(list[0].activeProjectCount).toBe(0)
    expect(list[0].archivedProjectCount).toBe(0)
  })
})

describe("activeProjectsOf / archivedProjectsOf", () => {
  beforeEach(() => {
    resetTables()
  })

  it("区分 active 与已归档项目（删除拦截只看 active）", () => {
    const cid = addConnection()
    const mk = (name: string, deleted: boolean) => {
      const r = db
        .insert(schema.projects)
        .values({
          name,
          slug: `p-${Math.random().toString(36).slice(2, 8)}`,
          gitUrl: "https://git.example.com/o/r.git",
          gitConnectionId: cid,
          platform: "gitea",
          apiBaseUrl: "https://git.example.com",
          status: "active",
          deletedAt: deleted ? new Date().toISOString() : null,
          createdAt: new Date().toISOString(),
        })
        .run()
      return Number(r.lastInsertRowid)
    }
    mk("活跃项目", false)
    mk("已删项目", true)

    expect(activeProjectsOf(cid, db).map((p) => p.name)).toEqual(["活跃项目"])
    expect(archivedProjectsOf(cid, db).map((p) => p.name)).toEqual(["已删项目"])
  })
})

describe("resolveProjectCreds 区分三种状态", () => {
  beforeEach(() => {
    resetTables()
  })

  it("正常绑定 → ok", () => {
    const cid = addConnection()
    const res = resolveProjectCreds({ gitConnectionId: cid }, db)
    expect(res.status).toBe("ok")
    if (res.status === "ok") {
      expect(res.creds.password).toBe("pass")
      expect(res.connection.id).toBe(cid)
    }
  })

  it("未绑定 → unbound（配置问题）", () => {
    const res = resolveProjectCreds({ gitConnectionId: null }, db)
    expect(res.status).toBe("unbound")
  })

  it("连接已被删除 → unbound（配置问题）", () => {
    const res = resolveProjectCreds({ gitConnectionId: 9999 }, db)
    expect(res.status).toBe("unbound")
  })

  it("凭据解密失败 → decrypt_failed（环境问题，与 unbound 必须区分）", () => {
    const cid = addConnection({ passwordEnc: "not-base64-garbage" })
    const res = resolveProjectCreds({ gitConnectionId: cid }, db)
    expect(res.status).toBe("decrypt_failed")
  })
})

// 关库放在所有 describe 之后：放中间会让后续 describe 的 beforeEach 打到已关闭的连接
afterAll(() => {
  sqlite.close()
})
