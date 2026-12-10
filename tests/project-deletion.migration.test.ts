import { describe, it, expect, beforeEach, afterEach } from "vitest"
import fs from "node:fs"
import path from "node:path"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import * as schema from "@/db/schema"

/**
 * 生产快照升级回归。
 *
 * fixture：.test_assets/db-v1.2/（生产库快照，含 app.db + app.db-wal + app.db-shm）。
 *
 * ⚠️ 两种读法含义完全不同：
 *   - 只带 app.db        → 上次 checkpoint 的状态 = **删除操作之前**（4 项目 / 78 审核 / 78 推送）
 *   - 带 app.db + -wal   → 生产当前状态 = **删除操作之后**（项目/审核/推送全为 0 行）
 * 必须整目录拷贝才能复现生产状态。
 *
 * ⚠️ fixture 含真实凭据与真实仓库地址 → 只在 .test_assets/（已 gitignore），绝不入库。
 * 本文件对 fixture **只读**，所有写入都落在临时副本上。
 */
const FIXTURE_DIR = path.resolve(import.meta.dirname, "..", ".test_assets", "db-v1.2")
const TMP_ROOT = path.resolve(import.meta.dirname, "..", ".test_assets", "migration-test")
const MIGRATIONS = "./drizzle" // cwd 相对；vitest 的 cwd 是仓库根

function hasFixture(): boolean {
  return fs.existsSync(path.join(FIXTURE_DIR, "app.db"))
}

/** 复制 fixture 到独立临时目录；withWal=false 时只拷 app.db（= 上次 checkpoint 状态） */
function copyFixture(dir: string, withWal: boolean): string {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const files = withWal ? ["app.db", "app.db-wal", "app.db-shm"] : ["app.db"]
  for (const f of files) {
    const src = path.join(FIXTURE_DIR, f)
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(dir, f))
  }
  return path.join(dir, "app.db")
}

function open(dbPath: string) {
  const sqlite = new Database(dbPath)
  sqlite.pragma("journal_mode = WAL")
  return { sqlite, db: drizzle(sqlite, { schema }) }
}

function count(sqlite: Database.Database, table: string): number {
  const row = sqlite.prepare("select count(*) c from " + table).get() as { c: number }
  return row.c
}

function joinCount(sqlite: Database.Database, child: string): number {
  const row = sqlite
    .prepare("select count(*) c from " + child + " t inner join projects p on t.project_id = p.id")
    .get() as { c: number }
  return row.c
}

describe("生产快照升级 + 归档语义", () => {
  beforeEach(() => {
    fs.mkdirSync(TMP_ROOT, { recursive: true })
  })
  afterEach(() => {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true })
  })

  it.skipIf(!hasFixture())("删除前的旧库升级后行数与 join 完全保持", () => {
    const dbPath = copyFixture(path.join(TMP_ROOT, "caseA"), false)
    const { sqlite, db } = open(dbPath)

    const before = {
      projects: count(sqlite, "projects"),
      reviews: count(sqlite, "review_records"),
      pushes: count(sqlite, "push_events"),
    }
    migrate(db, { migrationsFolder: MIGRATIONS })
    const after = {
      projects: count(sqlite, "projects"),
      reviews: count(sqlite, "review_records"),
      pushes: count(sqlite, "push_events"),
    }

    expect(after).toEqual(before)

    // 新列已加，且旧项目全为 NULL（= 现有项目行为零变化）
    const cols = sqlite.prepare("select name from pragma_table_info('projects')").all() as { name: string }[]
    expect(cols.map((c) => c.name)).toContain("deleted_at")
    expect(count(sqlite, "projects")).toBe(
      (sqlite.prepare("select count(*) c from projects where deleted_at is null").get() as { c: number }).c,
    )

    // 外键与完整性
    expect(sqlite.pragma("integrity_check", { simple: true })).toBe("ok")
    expect(sqlite.pragma("foreign_key_check")).toEqual([])

    // 历史仍能 join 到项目
    expect(joinCount(sqlite, "review_records")).toBe(before.reviews)
    expect(joinCount(sqlite, "push_events")).toBe(before.pushes)

    sqlite.close()
  })

  it.skipIf(!hasFixture())("迁移只执行一次，二次启动不重跑", () => {
    const dbPath = copyFixture(path.join(TMP_ROOT, "caseB"), false)
    const { sqlite, db } = open(dbPath)
    migrate(db, { migrationsFolder: MIGRATIONS })
    const applied1 = count(sqlite, "__drizzle_migrations")
    migrate(db, { migrationsFolder: MIGRATIONS })
    const applied2 = count(sqlite, "__drizzle_migrations")
    expect(applied2).toBe(applied1)
    sqlite.close()
  })

  it.skipIf(!hasFixture())("带 WAL 的生产当前状态升级后仍一致", () => {
    const dbPath = copyFixture(path.join(TMP_ROOT, "caseC"), true)
    const { sqlite, db } = open(dbPath)
    const before = {
      projects: count(sqlite, "projects"),
      reviews: count(sqlite, "review_records"),
      pushes: count(sqlite, "push_events"),
    }
    migrate(db, { migrationsFolder: MIGRATIONS })
    expect({
      projects: count(sqlite, "projects"),
      reviews: count(sqlite, "review_records"),
      pushes: count(sqlite, "push_events"),
    }).toEqual(before)
    expect(sqlite.pragma("integrity_check", { simple: true })).toBe("ok")
    expect(sqlite.pragma("foreign_key_check")).toEqual([])
    sqlite.close()
  })

  it.skipIf(!hasFixture())("归档语义：有历史保留、无历史可物理删", () => {
    const dbPath = copyFixture(path.join(TMP_ROOT, "caseD"), true)
    const { sqlite, db } = open(dbPath)
    migrate(db, { migrationsFolder: MIGRATIONS })
    const now = new Date().toISOString()
    const insProject = sqlite.prepare(
      "insert into projects (id,name,slug,git_url,auth_type,platform,status,created_at,deleted_at) values (?,?,?,?,?,?,?,?,?)",
    )

    // 有历史的归档项目
    insProject.run(90, "HasHistory", "s90", "http://x/y.git", "https", "gitea", "disabled", now, now)
    sqlite
      .prepare("insert into review_records (id,project_id,trigger_type,status,created_at) values (?,?,?,?,?)")
      .run(900, 90, "push", "success", now)
    // 无历史的归档项目
    insProject.run(91, "NoHistory", "s91", "http://x/y.git", "https", "gitea", "disabled", now, now)

    // 有历史 → 物理删被外键拦下
    expect(() => sqlite.prepare("delete from projects where id=90").run()).toThrow(/FOREIGN KEY/)
    // 无历史 → 物理删成功
    expect(() => sqlite.prepare("delete from projects where id=91").run()).not.toThrow()

    // 归档（有历史）→ 审核记录与项目行都保留
    sqlite
      .prepare("update projects set deleted_at=?, status='disabled', local_path=null, llm_config_id=null where id=90")
      .run(now)
    expect(joinCount(sqlite, "review_records")).toBe(1)
    expect(sqlite.pragma("integrity_check", { simple: true })).toBe("ok")
    sqlite.close()
  })
})