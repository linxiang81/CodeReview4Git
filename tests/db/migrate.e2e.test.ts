import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import fs from "node:fs"
import path from "node:path"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"

/**
 * `src/db/migrate.ts` 的端到端行为。
 *
 * 这里必须跑真实模块（不是复刻逻辑），因为要验证的正是「启动时会不会炸、
 * 报什么错」——这决定了升级失败时运维看到的是可执行的提示，还是运行期的
 * `no such column` 500。
 *
 * 隔离手段（不改动仓库自身的 drizzle/ 目录）：
 *   - 每个用例建独立工作目录，工作目录下的 `drizzle/` 就是要用的迁移集；
 *     模块按 cwd 解析 `./drizzle`，因此 chdir 到工作目录即可切换迁移集
 *   - `DATA_DIR` 指向独立数据目录，各用例互不干扰
 *   - 清掉 `globalThis.__cr4g_sqlite` 与模块缓存，保证每次拿到新库
 */

/**
 * 仓库根目录。
 *
 * 不能直接用 process.cwd()：vitest 的 cwd 取决于启动位置，
 * 而本文件要读写仓库根下的 drizzle/ 目录（真实迁移集）。
 * 从文件自身位置往上找 tsconfig.json 来定位，与 cwd 无关。
 */
const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..")
const TMP = path.join(REPO_ROOT, ".test_assets", "migrate-e2e")
const ORIGINAL_DATA_DIR = process.env.DATA_DIR

type GlobalWithDb = typeof globalThis & { __cr4g_sqlite?: unknown }

const REPO_DRIZZLE = path.join(REPO_ROOT, "drizzle")

type JournalEntry = {
  idx: number
  tag: string
  version: string
  when: number
  breakpoints: boolean
}

function readRepoJournal(): { version: string; dialect: string; entries: JournalEntry[] } {
  return JSON.parse(
    fs.readFileSync(path.join(REPO_DRIZZLE, "meta", "_journal.json"), "utf-8"),
  )
}

/**
 * 在 `workDir/drizzle` 造一个迁移集。
 * @param entries 要包含的条目；不传则取仓库完整迁移集
 */
function makeMigrationSet(
  workDir: string,
  entries?: JournalEntry[],
  sqls?: Record<string, string>,
): string {
  const dir = path.join(workDir, "drizzle")
  fs.mkdirSync(path.join(dir, "meta"), { recursive: true })
  const journal = readRepoJournal()
  const chosen = entries ?? journal.entries
  for (const e of chosen) {
    const sql = sqls?.[e.tag] ?? fs.readFileSync(path.join(REPO_DRIZZLE, `${e.tag}.sql`), "utf-8")
    fs.writeFileSync(path.join(dir, `${e.tag}.sql`), sql)
  }
  fs.writeFileSync(
    path.join(dir, "meta", "_journal.json"),
    JSON.stringify({ ...journal, entries: chosen }),
  )
  return dir
}

/** 用给定迁移目录建库（模拟「这个版本部署时库长这样」） */
function seedDb(dbPath: string, migrationsFolder: string): Database.Database {
  const sqlite = new Database(dbPath)
  sqlite.pragma("journal_mode = WAL")
  sqlite.pragma("foreign_keys = ON")
  migrate(drizzle(sqlite), { migrationsFolder })
  return sqlite
}

function tableNames(db: Database.Database): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
      name: string
    }[]
  ).map((t) => t.name)
}

async function loadMigrateModule() {
  vi.resetModules()
  closeGlobalDb()
  return import("@/db/migrate")
}

/**
 * 关掉 `@/db` 缓存的全局 sqlite 连接。
 *
 * Windows 上打开的文件不能删（EPERM），而测试要反复重建临时目录，
 * 所以每个用例前后都得把连接放掉，否则 rmSync 直接失败。
 */
function closeGlobalDb() {
  const g = globalThis as GlobalWithDb
  const db = g.__cr4g_sqlite as { close?: () => void } | undefined
  if (db?.close) {
    try {
      db.close()
    } catch {
      // 已关闭，忽略
    }
  }
  delete g.__cr4g_sqlite
}

describe("runMigrations 端到端", () => {
  let workDir: string
  let dataDir: string

  beforeEach(() => {
    // 先回到仓库根，再删临时目录：Windows 下 cwd 在待删目录里会 EPERM
    process.chdir(REPO_ROOT)
    fs.rmSync(TMP, { recursive: true, force: true })
    workDir = path.join(TMP, "work")
    dataDir = path.join(TMP, "data")
    fs.mkdirSync(workDir, { recursive: true })
    fs.mkdirSync(dataDir, { recursive: true })
    process.env.DATA_DIR = dataDir
  })

  afterEach(() => {
    process.chdir(REPO_ROOT)
    if (ORIGINAL_DATA_DIR === undefined) delete process.env.DATA_DIR
    else process.env.DATA_DIR = ORIGINAL_DATA_DIR
    closeGlobalDb()
    vi.resetModules()
    fs.rmSync(TMP, { recursive: true, force: true })
  })

  it("全新库：迁移全量应用，无异常", async () => {
    makeMigrationSet(workDir)
    process.chdir(workDir)

    const { runMigrations } = await loadMigrateModule()
    expect(() => runMigrations()).not.toThrow()

    const db = new Database(path.join(dataDir, "app.db"), { readonly: true })
    const tables = tableNames(db)
    // 全部 9 条迁移都应用了
    const applied = (
      db.prepare("SELECT count(*) c FROM __drizzle_migrations").get() as { c: number }
    ).c
    db.close()
    expect(tables).toContain("notification_configs")
    expect(tables).not.toContain("notify_channels")
    expect(applied).toBe(readRepoJournal().entries.length)
  })

  it("旧库升级：迁移补齐新表，保留旧数据", async () => {
    const journal = readRepoJournal()
    const oldEntries = journal.entries.filter((e) => e.idx <= 5)

    // 先用旧版本迁移集建库
    const oldWork = path.join(TMP, "oldwork")
    fs.mkdirSync(oldWork, { recursive: true })
    const oldDir = makeMigrationSet(oldWork, oldEntries)
    const dbPath = path.join(dataDir, "app.db")
    const sqlite = seedDb(dbPath, oldDir)
    sqlite
      .prepare(
        "INSERT INTO users (username,display_name,password_hash,role,status,must_change_password,created_at) VALUES ('bob','Bob','h','user','active',0,'2020-01-01')",
      )
      .run()
    sqlite.close()
    const beforeDb = new Database(dbPath, { readonly: true })
    const beforeTables = tableNames(beforeDb)
    beforeDb.close()
    expect(beforeTables).not.toContain("notification_configs")
    // 升级：工作目录放完整迁移集
    makeMigrationSet(workDir)
    process.chdir(workDir)
    const { runMigrations } = await loadMigrateModule()
    expect(() => runMigrations()).not.toThrow()

    const db = new Database(dbPath, { readonly: true })
    const tables = tableNames(db)
    expect(tables).toContain("notification_configs")
    expect(tables).not.toContain("notify_channels")
    // 旧数据保留
    const users = db.prepare("SELECT username FROM users").all() as { username: string }[]
    expect(users.map((u) => u.username)).toContain("bob")
    db.close()
  })

  it("迁移目录缺失：抛出可定位的错误", async () => {
    // 工作目录下没有 drizzle/
    process.chdir(workDir)
    const { runMigrations } = await loadMigrateModule()
    expect(() => runMigrations()).toThrow(/journal/i)
  })

  it("迁移文件缺失（journal 有但 .sql 没发布）：抛出错误", async () => {
    const dir = path.join(workDir, "drizzle")
    fs.mkdirSync(path.join(dir, "meta"), { recursive: true })
    fs.writeFileSync(
      path.join(dir, "meta", "_journal.json"),
      JSON.stringify(readRepoJournal()),
    )
    process.chdir(workDir)

    const { runMigrations } = await loadMigrateModule()
    expect(() => runMigrations()).toThrow(/No file .* found in .* folder/)
  })

  it("when 回退导致迁移被静默跳过：明确报错而不是带病运行", async () => {
    // 先用 when=1000 的迁移建库
    const seedWork = path.join(TMP, "seedwork")
    fs.mkdirSync(seedWork, { recursive: true })
    const seedDir = makeMigrationSet(seedWork, [
      { idx: 0, version: "6", when: 1000, tag: "0000_a", breakpoints: true },
    ], { "0000_a": "CREATE TABLE t_base (id integer);" })
    const dbPath = path.join(dataDir, "app.db")
    seedDb(dbPath, seedDir).close()

    // 升级用的迁移集：新增一条 when=500（比已应用的 1000 小）→ drizzle 会静默跳过
    makeMigrationSet(
      workDir,
      [
        { idx: 0, version: "6", when: 1000, tag: "0000_a", breakpoints: true },
        { idx: 1, version: "6", when: 500, tag: "0001_b", breakpoints: true },
      ],
      {
        "0000_a": "CREATE TABLE t_base (id integer);",
        "0001_b": "CREATE TABLE t_skipped (id integer);",
      },
    )
    process.chdir(workDir)

    const { runMigrations } = await loadMigrateModule()
    let err: Error | null = null
    try {
      runMigrations()
    } catch (e) {
      err = e as Error
    }
    expect(err, "when 回退时应报错，实际未报错").not.toBeNull()
    expect(err!.message).toMatch(/迁移未完整应用/)
    expect(err!.message).toMatch(/0001_b/)

    // 事实核对：drizzle 自己不会报错，也不会建表
    const db = new Database(dbPath, { readonly: true })
    const skippedTables = tableNames(db)
    db.close()
    expect(skippedTables).not.toContain("t_skipped")
  })

  it("journal 里两条迁移内容完全相同且后者 when 回退：仍能检出后者未应用", async () => {
    // 回归：早期实现按 hash 判定，会把「内容相同」的后一条误判为已应用（假阴性）。
    // 实测：已应用 when=3000 的 0000_a，再引入内容相同、when=500 的 0001_b，
    // drizzle 静默跳过 0001_b，按 hash 判定却认为它已应用。
    const seedWork = path.join(TMP, "seedwork")
    fs.mkdirSync(seedWork, { recursive: true })
    const SAME = "CREATE TABLE t_same (id integer);"
    const seedDir = makeMigrationSet(
      seedWork,
      [{ idx: 0, version: "6", when: 3000, tag: "0000_a", breakpoints: true }],
      { "0000_a": SAME },
    )
    const dbPath = path.join(dataDir, "app.db")
    seedDb(dbPath, seedDir).close()

    makeMigrationSet(
      workDir,
      [
        { idx: 0, version: "6", when: 3000, tag: "0000_a", breakpoints: true },
        { idx: 1, version: "6", when: 500, tag: "0001_b", breakpoints: true },
      ],
      { "0000_a": SAME, "0001_b": SAME },
    )
    process.chdir(workDir)

    const { runMigrations } = await loadMigrateModule()
    let err: Error | null = null
    try {
      runMigrations()
    } catch (e) {
      err = e as Error
    }
    expect(err, "内容相同的后一条被静默跳过，应报错").not.toBeNull()
    expect(err!.message).toMatch(/0001_b/)
  })

  it("__drizzle_migrations 缺 hash 列：给出可读错误而非 no such column", async () => {
    // 极旧版本 / 手工建表的场景：表里没有 hash 列
    const dbPath = path.join(dataDir, "app.db")
    const sqlite = new Database(dbPath)
    sqlite.exec(
      "CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, created_at numeric)",
    )
    sqlite.close()

    // 迁移目录存在（避免 migrator 先报目录缺失）
    makeMigrationSet(workDir)
    process.chdir(workDir)

    const { runMigrations } = await loadMigrateModule()
    let err: Error | null = null
    try {
      runMigrations()
    } catch (e) {
      err = e as Error
    }
    expect(err, "缺 hash 列时应报错").not.toBeNull()
    expect(err!.message).toMatch(/缺少必需的列/)
    expect(err!.message).toMatch(/hash/)
    expect(err!.message).not.toMatch(/no such column/)
  })

  it("__drizzle_migrations 缺 created_at 列：同样拦下（不只查 hash）", async () => {
    // 回归：只校验 hash 列时，「有 hash 但缺 created_at」的表会漏过去，
    // 下一步 SELECT created_at 就抛 "no such column: created_at"——正是
    // 本次重构想消除的「与真实根因无关的难读错误」。
    const dbPath = path.join(dataDir, "app.db")
    const sqlite = new Database(dbPath)
    sqlite.exec("CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text)")
    sqlite.close()

    makeMigrationSet(workDir)
    process.chdir(workDir)

    const { runMigrations } = await loadMigrateModule()
    let err: Error | null = null
    try {
      runMigrations()
    } catch (e) {
      err = e as Error
    }
    expect(err, "缺 created_at 列时应报错").not.toBeNull()
    expect(err!.message).toMatch(/缺少必需的列/)
    expect(err!.message).toMatch(/created_at/)
    expect(err!.message).not.toMatch(/no such column/)
  })

  it("迁移文件被改动：只告警不阻断启动（不影响运行时功能）", async () => {
    // 用仓库真实迁移建库，这样漂移检查不会因「表不全」而先报错
    const journal = readRepoJournal()
    const seedDir = makeMigrationSet(path.join(TMP, "seedwork"), journal.entries)
    const dbPath = path.join(dataDir, "app.db")
    seedDb(dbPath, seedDir).close()

    // 事后编辑一条已应用的迁移文件（when 不变，hash 变了）
    const edited = journal.entries[0]
    const originalSql = fs.readFileSync(
      path.join(REPO_DRIZZLE, `${edited.tag}.sql`),
      "utf-8",
    )
    makeMigrationSet(
      workDir,
      journal.entries,
      { [edited.tag]: originalSql.replace(/;(\s*)$/, "; -- 后加的注释\n") },
    )
    process.chdir(workDir)

    const warns: string[] = []
    const origWarn = console.warn
    console.warn = (...args: unknown[]) => {
      warns.push(args.map(String).join(" "))
    }
    try {
      const { runMigrations } = await loadMigrateModule()
      // drifted 不影响运行时（drizzle 按 when 判重，不会重跑）→ 不该阻断启动。
      // 这是有意的 fail-open：给已应用的迁移加一行注释不该让服务起不来。
      expect(() => runMigrations()).not.toThrow()
      const warned = warns.find((w) => w.includes(edited.tag))
      expect(warned, `应记录 drifted 告警，实际：${JSON.stringify(warns)}`).toBeTruthy()
      // 告警必须说明「不要改 when」并给出核验手段
      expect(warned).toMatch(/不要改 journal 里的 when/)
      expect(warned).toMatch(/PRAGMA table_info/)
      expect(warned).toMatch(/UPDATE __drizzle_migrations SET hash/)
      // 告警里的 UPDATE 必须是合法 SQL：多条时用 IN (...)，不能用「或」
      expect(warned).toMatch(/WHERE created_at IN \(/)
      expect(warned).not.toMatch(/created_at = \d+ 或/)
    } finally {
      console.warn = origWarn
    }
  })

  it("多条 drifted 时告警里的 UPDATE 是合法 SQL", async () => {
    // 回归：告警里原来拼的是 `WHERE created_at = 123 或 456`——不是合法 SQL，
    // 运维照着执行会直接报语法错误。必须是 IN (...)。
    const journal = readRepoJournal()
    const seedDir = makeMigrationSet(path.join(TMP, "seedwork"), journal.entries)
    const dbPath = path.join(dataDir, "app.db")
    seedDb(dbPath, seedDir).close()

    // 改动两条已应用的迁移文件
    const edited = journal.entries.slice(0, 2)
    const sqlOverrides: Record<string, string> = {}
    for (const e of edited) {
      const orig = fs.readFileSync(path.join(REPO_DRIZZLE, `${e.tag}.sql`), "utf-8")
      sqlOverrides[e.tag] = orig.replace(/;(\s*)$/, "; -- 注释\n")
    }
    makeMigrationSet(workDir, journal.entries, sqlOverrides)
    process.chdir(workDir)

    const warns: string[] = []
    const origWarn = console.warn
    console.warn = (...args: unknown[]) => {
      warns.push(args.map(String).join(" "))
    }
    try {
      const { runMigrations } = await loadMigrateModule()
      expect(() => runMigrations()).not.toThrow()
      const warned = warns.find((w) => w.includes("条已应用的迁移文件"))
      expect(warned).toBeTruthy()
      const sqlLine = warned!.split("\n").find((l) => l.includes("UPDATE __drizzle_migrations"))
      expect(sqlLine, "告警里应有 UPDATE 语句").toBeTruthy()
      expect(sqlLine).toMatch(/WHERE created_at IN \(\d+, \d+\)/)
      expect(sqlLine).not.toMatch(/或/)
      // 抽出来的 SQL 片段应当能被 SQLite 解析
      const sqlite = new Database(":memory:")
      sqlite.exec(
        "CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)",
      )
      const stmt = sqlLine!.trim().replace(/^UPDATE/, "UPDATE").replace(/'[^']*'/, "'x'")
      expect(() => sqlite.prepare(stmt).run()).not.toThrow()
      sqlite.close()
    } finally {
      console.warn = origWarn
    }
  })

  it("when 回退：错误信息给出「改 when」的建议（根因 A）", async () => {
    const seedWork = path.join(TMP, "seedwork")
    fs.mkdirSync(seedWork, { recursive: true })
    const seedDir = makeMigrationSet(
      seedWork,
      [{ idx: 0, version: "6", when: 1000, tag: "0000_a", breakpoints: true }],
      { "0000_a": "CREATE TABLE t_base (id integer);" },
    )
    const dbPath = path.join(dataDir, "app.db")
    seedDb(dbPath, seedDir).close()

    makeMigrationSet(
      workDir,
      [
        { idx: 0, version: "6", when: 1000, tag: "0000_a", breakpoints: true },
        { idx: 1, version: "6", when: 500, tag: "0001_b", breakpoints: true },
      ],
      {
        "0000_a": "CREATE TABLE t_base (id integer);",
        "0001_b": "CREATE TABLE t_skipped (id integer);",
      },
    )
    process.chdir(workDir)

    const { runMigrations } = await loadMigrateModule()
    let err: Error | null = null
    try {
      runMigrations()
    } catch (e) {
      err = e as Error
    }
    expect(err).not.toBeNull()
    expect(err!.message).toMatch(/根因 A/)
    expect(err!.message).toMatch(/把 drizzle\/meta\/_journal\.json 中该条目的 when 改成/)
    // drifted 现在只告警，不进错误信息
    expect(err!.message).not.toMatch(/根因 B/)
  })

  it("schema.ts 期望的列在库里缺失：明确报错", async () => {
    // 用只到 idx=1 的迁移建库 —— review_records 还没有 commits_json 等列
    const seedWork = path.join(TMP, "seedwork")
    fs.mkdirSync(seedWork, { recursive: true })
    const journal = readRepoJournal()
    const seedDir = makeMigrationSet(
      seedWork,
      journal.entries.filter((e) => e.idx <= 1),
    )
    const dbPath = path.join(dataDir, "app.db")
    seedDb(dbPath, seedDir).close()

    // 升级用的迁移集与已应用的完全相同（模拟「迁移文件没随代码发布」）
    makeMigrationSet(workDir, journal.entries.filter((e) => e.idx <= 1))
    process.chdir(workDir)

    const { runMigrations } = await loadMigrateModule()
    let err: Error | null = null
    try {
      runMigrations()
    } catch (e) {
      err = e as Error
    }
    expect(err, "schema 漂移时应报错，实际未报错").not.toBeNull()
    expect(err!.message).toMatch(/数据库结构与 schema\.ts 不一致/)
    expect(err!.message).toMatch(/commits_json/)
  })

  it("真实 drizzle 写入的 created_at 能被按 when 命中（身份认定的等价性）", async () => {
    // 回归：身份认定靠 String(when) === String(created_at) 的字符串相等。
    // 这个等价关系目前没有测试覆盖——若 drizzle 将来在写入时引入浮点/精度
    // 处理差异，所有条目都会查不到而被误判为 missing，导致应用无法启动
    // 且错误信息指向错误根因。这里用真实 migrate() 写入的值验证它确实相等。
    const work = path.join(TMP, "identity")
    fs.mkdirSync(work, { recursive: true })
    const WHEN = 1789578108756
    makeMigrationSet(
      work,
      [{ idx: 0, version: "6", when: WHEN, tag: "0000_a", breakpoints: true }],
      { "0000_a": "CREATE TABLE t_identity (id integer);" },
    )
    const dbPath = path.join(TMP, "identity.db")
    for (const f of [dbPath, dbPath + "-wal", dbPath + "-shm"])
      if (fs.existsSync(f)) fs.unlinkSync(f)
    const sqlite = seedDb(dbPath, path.join(work, "drizzle"))

    const row = sqlite
      .prepare("SELECT created_at, hash FROM __drizzle_migrations")
      .get() as { created_at: number; hash: string }
    sqlite.close()

    // 与 journal 的 when 严格相等（字符串与数值两种形式）
    expect(String(row.created_at)).toBe(String(WHEN))
    expect(Number(row.created_at)).toBe(WHEN)
    // 毫秒时间戳在 JS number 的精确整数范围内
    expect(Number.isSafeInteger(Number(row.created_at))).toBe(true)
  })

  it("journal 结构异常（entries 不是数组）：抛可读错误而非 TypeError", async () => {
    const dir = path.join(workDir, "drizzle")
    fs.mkdirSync(path.join(dir, "meta"), { recursive: true })
    fs.writeFileSync(
      path.join(dir, "meta", "_journal.json"),
      JSON.stringify({ version: "7", dialect: "sqlite" }),
    )
    process.chdir(workDir)

    const { runMigrations } = await loadMigrateModule()
    let err: Error | null = null
    try {
      runMigrations()
    } catch (e) {
      err = e as Error
    }
    expect(err, "journal 结构异常时应报错").not.toBeNull()
    expect(err!.message).toMatch(/journal 结构异常/)
    expect(err!.message).not.toMatch(/Cannot read propert/)
  })

  it("journal 解析失败：记 warn 而不是静默吞掉", async () => {
    const dir = path.join(workDir, "drizzle")
    fs.mkdirSync(path.join(dir, "meta"), { recursive: true })
    fs.writeFileSync(path.join(dir, "meta", "_journal.json"), "{ 不是合法 JSON")
    process.chdir(workDir)

    const warns: string[] = []
    const origWarn = console.warn
    console.warn = (...args: unknown[]) => {
      warns.push(args.map(String).join(" "))
    }
    try {
      const { runMigrations } = await loadMigrateModule()
      // journal 坏掉时 migrator 自己会抛（它也要读 journal）
      expect(() => runMigrations()).toThrow()
      expect(
        warns.some((w) => w.includes("无法解析")),
        `应记录 warn，实际：${JSON.stringify(warns)}`,
      ).toBe(true)
    } finally {
      console.warn = origWarn
    }
  })

  it("迁移目录不在 cwd 下但 cwd 是 standalone：能找到父级目录", async () => {
    // 模拟 standalone 布局：cwd = <root>/.next/standalone，迁移目录在 <root>/drizzle
    const root = path.join(TMP, "standalone-root")
    const standaloneDir = path.join(root, ".next", "standalone")
    fs.mkdirSync(standaloneDir, { recursive: true })
    makeMigrationSet(root)
    process.chdir(standaloneDir)
    process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = "{}"

    try {
      const { runMigrations } = await loadMigrateModule()
      expect(() => runMigrations()).not.toThrow()
    } finally {
      delete process.env.__NEXT_PRIVATE_STANDALONE_CONFIG
    }
  })

  it("standalone 标记消失时靠 cwd 形状仍能找到父级目录", async () => {
    // 回归：`__NEXT_PRIVATE_STANDALONE_CONFIG` 是 Next 私有 API（下划线前缀），
    // 大版本升级后可能改名或移除。standalone 的 server.js 会 process.chdir(__dirname)，
    // 所以 cwd 末段是 standalone、上级是 .next —— 用它做不依赖私有变量的兜底判据。
    const root = path.join(TMP, "standalone-root2")
    const standaloneDir = path.join(root, ".next", "standalone")
    fs.mkdirSync(standaloneDir, { recursive: true })
    makeMigrationSet(root)
    process.chdir(standaloneDir)
    delete process.env.__NEXT_PRIVATE_STANDALONE_CONFIG

    const { runMigrations } = await loadMigrateModule()
    expect(() => runMigrations()).not.toThrow()
  })

  it("非 standalone 时不做父级探测（避免误命中仓库外的同名目录）", async () => {
    // cwd 的父目录下放一个无关的 drizzle/，非 standalone 时不应被采用
    const parent = path.join(TMP, "parent")
    const child = path.join(parent, "child")
    fs.mkdirSync(child, { recursive: true })
    makeMigrationSet(parent)
    delete process.env.__NEXT_PRIVATE_STANDALONE_CONFIG
    process.chdir(child)

    const { runMigrations } = await loadMigrateModule()
    // cwd 下没有 drizzle/，父级的也不该被采用 → migrator 报目录缺失
    expect(() => runMigrations()).toThrow(/journal/i)
  })
})
