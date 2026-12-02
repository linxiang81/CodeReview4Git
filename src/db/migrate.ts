import fs from "node:fs"
import path from "node:path"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { getDb, getSqlite } from "@/db"
import * as schema from "@/db/schema"
import { getTableConfig, SQLiteTable } from "drizzle-orm/sqlite-core"
import { is } from "drizzle-orm"

/**
 * 启动时自动执行数据库迁移。
 *
 * 定位：`src/instrumentation.ts` 的 `register()` 在 Next 启动钩子里调用它。
 * 官方语义是「register 必须在 server ready 之前完成」，所以这里的异常
 * 会让整个进程起不来——这是**期望行为**：迁移失败就该启动失败，
 * 带着半套 schema 跑起来才会出现「功能不正常」这种更难查的问题。
 */

/** 迁移 SQL 目录。相对 cwd，standalone 产物里靠 Dockerfile 整份 COPY。 */
const MIGRATIONS_FOLDER = "./drizzle"

type JournalEntry = {
  idx: number
  version: string
  when: number
  tag: string
  breakpoints?: boolean
}

type Journal = {
  version: string
  dialect: string
  entries: JournalEntry[]
}

/**
 * 定位迁移目录。
 *
 * `migrationsFolder` 是 **cwd 相对**路径。裸机 `npm start` / `npm run dev` 的
 * cwd = 项目根，没问题；但容器里走的是 `standalone-entry.js` → Next 生成的
 * `.next/standalone/server.js`，cwd 仍是 `/app`（Dockerfile 的 WORKDIR），
 * 靠 Dockerfile 的 `COPY --from=builder /app/drizzle ./drizzle` 兜底。
 *
 * 一旦 cwd 不是项目根（例如被 systemd / supervisor 用别的工作目录拉起、
 * 或有人 `cd / && node /app/standalone-entry.js`），`./drizzle` 就不存在，
 * migrator 抛 "Can't find meta/_journal.json file"，register() 抛出去，
 * 进程直接退出。这里做一次多候选探测并给出可执行的错误信息。
 */
function resolveMigrationsFolder(): string {
  const candidates = [
    MIGRATIONS_FOLDER,
    path.resolve(process.cwd(), "drizzle"),
    // standalone 产物里迁移目录与 .next/standalone 同级
    path.resolve(process.cwd(), "..", "drizzle"),
  ]
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "meta", "_journal.json"))) return dir
  }
  // 都没找到：返回默认值，让 migrator 抛它自己的错（信息更准确）
  return MIGRATIONS_FOLDER
}

function readJournal(folder: string): Journal | null {
  try {
    const p = path.join(folder, "meta", "_journal.json")
    if (!fs.existsSync(p)) return null
    return JSON.parse(fs.readFileSync(p, "utf-8")) as Journal
  } catch {
    return null
  }
}

/**
 * 检查「journal 里有、但数据库没应用」的迁移。
 *
 * drizzle 的 migrator 判重用的是 `Number(lastDbMigration.created_at) < migration.folderMillis`
 * （见 `node_modules/drizzle-orm/sqlite-core/dialect.js` 的 `migrate()`）。
 * 也就是说：**只要一条迁移的 `when` 比库里已应用的最大 `when` 小，它会被静默跳过，
 * 不报错、不回滚**。触发条件在真实升级里并不罕见：
 *   - 生成迁移时机器时钟被回调 / 跨时区
 *   - cherry-pick 或手工合并两个分支的 journal
 *   - 手工编辑过 `meta/_journal.json`
 *
 * 一旦命中，升级后的代码访问新列会直接 `no such column`，
 * 而日志里一句错误都没有——这就是「功能不正常」最难查的形态。
 * 所以这里在 migrate 之后显式核对一遍，缺哪条就报哪条。
 */
function findUnappliedMigrations(
  folder: string,
  appliedWhens: number[],
): JournalEntry[] {
  const journal = readJournal(folder)
  if (!journal) return []
  const applied = new Set(appliedWhens.map(String))
  return journal.entries.filter((e) => !applied.has(String(e.when)))
}

/** 读取库里已应用的迁移时间戳（表不存在 = 全新库，返回空）。 */
function readAppliedWhens(): number[] {
  const sqlite = getSqlite()
  const tableExists = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'",
    )
    .get()
  if (!tableExists) return []
  return (
    sqlite
      .prepare("SELECT created_at FROM __drizzle_migrations ORDER BY created_at")
      .all() as { created_at: number }[]
  ).map((r) => Number(r.created_at))
}

/**
 * schema.ts 与实际数据库结构的漂移检查（只查「代码期望的列，库里没有」）。
 *
 * 覆盖的场景：**改了 schema.ts 但忘了跑 `npx drizzle-kit generate`**。
 * 这时 drizzle/ 目录里的 SQL 不含新列，启动时迁移「成功」了，
 * 但代码访问新列时 500。这类问题在没有显式检查时只能在用户点页面时才暴露。
 *
 * 只做单向检查（期望 ⊆ 实际）。反方向不查：库里多出的列是历史兼容的正常状态
 * （例如删掉 schema 字段后旧列仍留在库里），不是错误。
 */
function findSchemaDrift(): string[] {
  const sqlite = getSqlite()
  const problems: string[] = []
  for (const value of Object.values(schema)) {
    if (!is(value, SQLiteTable)) continue
    const cfg = getTableConfig(value)
    const tableName = cfg.name
    const tableExists = sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name = ?",
      )
      .get(tableName)
    if (!tableExists) {
      problems.push(`表 ${tableName} 不存在（迁移未执行或 schema 改了但没生成迁移）`)
      continue
    }
    const actual = (
      sqlite
        .prepare("SELECT name FROM pragma_table_info(?)")
        .all(tableName) as { name: string }[]
    ).map((c) => c.name)
    for (const col of cfg.columns) {
      if (!actual.includes(col.name)) {
        problems.push(`表 ${tableName} 缺少列 ${col.name}`)
      }
    }
  }
  return problems
}

/**
 * 执行迁移。
 *
 * 失败时抛出的异常会一路冒到 `register()`，让 Next 报
 * "Failed to prepare server" 并退出进程——这是刻意的：
 * 带着半套 schema 继续跑，症状会漂移到任意 API 上，排查成本高得多。
 */
export function runMigrations(): void {
  const folder = resolveMigrationsFolder()
  const db = getDb()
  migrate(db, { migrationsFolder: folder })

  const unapplied = findUnappliedMigrations(folder, readAppliedWhens())
  if (unapplied.length > 0) {
    const details = unapplied
      .map((e) => `${e.tag} (when=${e.when})`)
      .join(", ")
    throw new Error(
      `数据库迁移未完整应用：${details}。\n` +
        `原因通常是该迁移的 when 时间戳小于库中已应用的最大时间戳，` +
        `drizzle migrator 会静默跳过（不报错）。\n` +
        `请修正 drizzle/meta/_journal.json 中这些条目的 when 值（改为大于已应用的最大值），` +
        `或手工在库中执行对应 SQL 后补记 __drizzle_migrations。`,
    )
  }

  const drift = findSchemaDrift()
  if (drift.length > 0) {
    throw new Error(
      `数据库结构与 schema.ts 不一致：\n` +
        drift.map((d) => `  - ${d}`).join("\n") +
        `\n多半是改了 src/db/schema.ts 却忘了执行 npx drizzle-kit generate，` +
        `或忘记把 drizzle/ 目录随代码提交。`,
    )
  }
}
