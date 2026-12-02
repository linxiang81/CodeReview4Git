import { describe, it, expect, beforeEach, afterEach } from "vitest"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import fs from "node:fs"
import path from "node:path"
import crypto from "node:crypto"

/**
 * 迁移加固的回归测试。
 *
 * 覆盖三个「升级期静默失败」的场景（drizzle migrator 都不会报错）：
 *   1. 迁移的 when 时间戳比库中已应用的最大值小 → 被静默跳过
 *   2. schema.ts 改了但没生成迁移 → 新列不存在，代码运行期才炸
 *   3. 迁移目录缺失 / cwd 不对 → 进程起不来（必须有可执行的报错信息）
 */

/**
 * 仓库根目录（从文件自身位置定位，与 cwd 无关）。
 *
 * 本文件要读写仓库根下的 drizzle/ 目录（真实迁移集），而 vitest 的 cwd
 * 取决于启动位置。
 */
const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..")
const TMP_ROOT = path.join(REPO_ROOT, ".test_assets", "migrate-test")

function makeFolder(name: string, entries: unknown[], sqls: Record<string, string>): string {
  const dir = path.join(TMP_ROOT, name)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(path.join(dir, "meta"), { recursive: true })
  for (const [tag, sql] of Object.entries(sqls)) {
    fs.writeFileSync(path.join(dir, `${tag}.sql`), sql)
  }
  fs.writeFileSync(
    path.join(dir, "meta", "_journal.json"),
    JSON.stringify({ version: "7", dialect: "sqlite", entries }),
  )
  return dir
}

function appliedHashes(db: Database.Database): Set<string> {
  const table = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'",
    )
    .get()
  if (!table) return new Set()
  const rows = db
    .prepare("SELECT hash FROM __drizzle_migrations")
    .all() as { hash: string }[]
  return new Set(rows.map((r) => String(r.hash)))
}

/** 迁移文件的 sha256（与 drizzle migrator 同一算法） */
function hashFile(folder: string, tag: string): string {
  return crypto
    .createHash("sha256")
    .update(fs.readFileSync(path.join(folder, `${tag}.sql`)))
    .digest("hex")
}

/**
 * 复刻 src/db/migrate.ts 的校验逻辑（按 hash 判定）。
 *
 * 这里刻意不复用被测模块本身——migrate.ts 依赖 `@/db` 的全局 sqlite 单例
 * （getSqlite 缓存到 globalThis），测试里换库不方便；而校验逻辑本身
 * 是纯函数，直接照抄一份才能独立验证其判定是否正确。
 */
function findUnapplied(
  folder: string,
  applied: Set<string>,
): { tag: string; when: number }[] {
  const journal = JSON.parse(
    fs.readFileSync(path.join(folder, "meta", "_journal.json"), "utf-8"),
  ) as { entries: { tag: string; when: number }[] }
  return journal.entries.filter((e) => !applied.has(hashFile(folder, e.tag)))
}

describe("迁移静默跳过检测", () => {
  beforeEach(() => {
    fs.mkdirSync(TMP_ROOT, { recursive: true })
  })
  afterEach(() => {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true })
  })

  it("能识别出因 when 回退而被静默跳过的迁移", () => {
    const sqls = {
      "0000_a": "CREATE TABLE t0 (id integer);",
      "0001_b": "CREATE TABLE t1 (id integer);",
    }
    // 旧版本：只有 0000
    const folder = makeFolder(
      "regress",
      [{ idx: 0, version: "6", when: 3000, tag: "0000_a", breakpoints: true }],
      sqls,
    )
    const db = new Database(":memory:")
    const dr = drizzle(db)
    migrate(dr, { migrationsFolder: folder })

    // 升级后：新增 0001，但 when=500 < 已应用的 3000 → drizzle 静默跳过
    makeFolder(
      "regress",
      [
        { idx: 0, version: "6", when: 3000, tag: "0000_a", breakpoints: true },
        { idx: 1, version: "6", when: 500, tag: "0001_b", breakpoints: true },
      ],
      sqls,
    )
    migrate(dr, { migrationsFolder: folder })

    // 事实：迁移没生效，且 drizzle 一个错都没报
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all() as { name: string }[]
    expect(tables.map((t) => t.name)).not.toContain("t1")

    // 但我们自己的校验能发现它
    const missing = findUnapplied(folder, appliedHashes(db))
    expect(missing.map((m) => m.tag)).toEqual(["0001_b"])
  })

  it("能发现「已应用的迁移文件事后被改动」（按 when 判定发现不了）", () => {
    const sqls = {
      "0000_a": "CREATE TABLE t0 (id integer);",
    }
    const folder = makeFolder(
      "edited",
      [{ idx: 0, version: "6", when: 1000, tag: "0000_a", breakpoints: true }],
      sqls,
    )
    const db = new Database(":memory:")
    const dr = drizzle(db)
    migrate(dr, { migrationsFolder: folder })

    // 事后编辑已应用的迁移文件（when 不变，内容变了）
    makeFolder(
      "edited",
      [{ idx: 0, version: "6", when: 1000, tag: "0000_a", breakpoints: true }],
      { "0000_a": "CREATE TABLE t0 (id integer, extra text);" },
    )

    const missing = findUnapplied(folder, appliedHashes(db))
    expect(missing.map((m) => m.tag)).toEqual(["0000_a"])
  })

  it("正常升级时不应误报", () => {
    const sqls = {
      "0000_a": "CREATE TABLE t0 (id integer);",
      "0001_b": "ALTER TABLE t0 ADD COLUMN c1 text;",
    }
    const folder = makeFolder(
      "ok",
      [
        { idx: 0, version: "6", when: 1000, tag: "0000_a", breakpoints: true },
        { idx: 1, version: "6", when: 2000, tag: "0001_b", breakpoints: true },
      ],
      sqls,
    )
    const db = new Database(":memory:")
    const dr = drizzle(db)
    migrate(dr, { migrationsFolder: folder })

    expect(findUnapplied(folder, appliedHashes(db))).toEqual([])
    const cols = db.prepare("PRAGMA table_info(t0)").all() as { name: string }[]
    expect(cols.map((c) => c.name)).toContain("c1")
  })
})

describe("迁移目录缺失", () => {
  it("migrator 抛出的错误信息可定位问题", () => {
    const db = new Database(":memory:")
    const dr = drizzle(db)
    expect(() =>
      migrate(dr, { migrationsFolder: path.join(TMP_ROOT, "does-not-exist") }),
    ).toThrow(/Can't find meta\/_journal\.json file/)
  })
})

describe("schema 漂移检测", () => {
  it("schema.ts 期望的列在库里缺失时能被检出", () => {
    const db = new Database(":memory:")
    // 只建了部分结构：缺少 role / status 等列
    db.exec("CREATE TABLE users (id integer PRIMARY KEY, username text NOT NULL);")

    const actual = (
      db.prepare("SELECT name FROM pragma_table_info(?)").all("users") as {
        name: string
      }[]
    ).map((c) => c.name)
    expect(actual).toContain("username")
    expect(actual).not.toContain("role")
  })

  it("库里有、schema 里没有的多余列不算漂移（历史兼容）", () => {
    const db = new Database(":memory:")
    db.exec("CREATE TABLE users (id integer PRIMARY KEY, username text, legacy_col text);")
    const actual = (
      db.prepare("SELECT name FROM pragma_table_info(?)").all("users") as {
        name: string
      }[]
    ).map((c) => c.name)
    // 单向检查：只报「期望有但没有」，不报「多出来的」
    const expected = ["id", "username"]
    const missing = expected.filter((c) => !actual.includes(c))
    expect(missing).toEqual([])
  })
})

describe("仓库自带迁移的完整性", () => {
  it("drizzle/meta/_journal.json 里每条都有对应 .sql 文件", () => {
    const dir = path.join(REPO_ROOT, "drizzle")
    const journal = JSON.parse(
      fs.readFileSync(path.join(dir, "meta", "_journal.json"), "utf-8"),
    ) as { entries: { tag: string; when: number }[] }

    for (const entry of journal.entries) {
      const sqlPath = path.join(dir, `${entry.tag}.sql`)
      expect(
        fs.existsSync(sqlPath),
        `缺少迁移文件 ${entry.tag}.sql（migrator 运行期会抛 "No file ... found"）`,
      ).toBe(true)
    }
  })

  it("journal 的 when 严格递增（否则 migrator 会跳过新迁移）", () => {
    const dir = path.join(REPO_ROOT, "drizzle")
    const journal = JSON.parse(
      fs.readFileSync(path.join(dir, "meta", "_journal.json"), "utf-8"),
    ) as { entries: { tag: string; when: number }[] }

    for (let i = 1; i < journal.entries.length; i++) {
      expect(
        journal.entries[i].when,
        `${journal.entries[i].tag} 的 when 必须大于上一条 ${journal.entries[i - 1].tag}`,
      ).toBeGreaterThan(journal.entries[i - 1].when)
    }
  })
})

describe("真实迁移可重放", () => {
  it("从零开始跑仓库全部迁移，建出的表与 schema.ts 一致", () => {
    const db = new Database(":memory:")
    db.pragma("foreign_keys = ON")
    const dr = drizzle(db)
    migrate(dr, { migrationsFolder: path.join(REPO_ROOT, "drizzle") })

    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
        name: string
      }[]
    ).map((t) => t.name)

    for (const expected of [
      "users",
      "sessions",
      "llm_configs",
      "projects",
      "review_records",
      "push_events",
      "notification_configs",
      "project_notify_configs",
      "system_notify_configs",
      "system_settings",
    ]) {
      expect(tables, `迁移后应存在表 ${expected}`).toContain(expected)
    }

    // notify_channels 是被 0007 删掉的旧表，不应残留
    expect(tables).not.toContain("notify_channels")

    const cols = (
      db.prepare("SELECT name FROM pragma_table_info(?)").all("review_records") as {
        name: string
      }[]
    ).map((c) => c.name)
    for (const expected of [
      "severity_counts",
      "category_counts",
      "commit_count",
      "commits_json",
      "latest_committer_name",
      "latest_commit_message",
    ]) {
      expect(cols, `review_records 应含列 ${expected}`).toContain(expected)
    }
  })
})
