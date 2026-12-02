import fs from "node:fs"
import path from "node:path"
import crypto from "node:crypto"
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
 * cwd = 项目根，没问题；容器里走的是 `standalone-entry.js` → Next 生成的
 * `.next/standalone/server.js`，cwd 仍是 `/app`（Dockerfile 的 WORKDIR），
 * 靠 Dockerfile 的 `COPY --from=builder /app/drizzle ./drizzle` 兜底。
 *
 * 一旦 cwd 不是项目根（例如被 systemd / supervisor 用别的工作目录拉起、
 * 或有人 `cd / && node /app/standalone-entry.js`），`./drizzle` 就不存在，
 * migrator 抛 "Can't find meta/_journal.json file"，register() 抛出去，
 * 进程直接退出。
 *
 * 候选策略：**只认 cwd 下的 drizzle**，外加一条**受 standalone 标记约束**的
 * 向上探测。
 *
 * - 不做无条件的向上探测：cwd 在项目根时 `../drizzle` 会指到仓库外的目录，
 *   开发机上恰好存在同名无关目录时会被误判成迁移目录并执行错误的迁移集。
 * - 向上探测只在 standalone 产物里才考虑——那里的迁移目录确实可能不在 cwd 下
 *   （镜像布局是 `/app/drizzle` + `/app/.next/standalone/server.js`，
 *   从 standalone 目录启动时需要往上找）。Next 在 standalone 启动时会注入
 *   `__NEXT_PRIVATE_STANDALONE_CONFIG`，用它当标记比猜 `__dirname` 可靠
 *   （构建产物路径因部署方式而异）。
 */
function resolveMigrationsFolder(): string {
  const candidates = [MIGRATIONS_FOLDER]
  if (process.env.__NEXT_PRIVATE_STANDALONE_CONFIG) {
    // standalone 产物：迁移目录可能在 cwd 的上 1~3 层
    let dir = process.cwd()
    for (let i = 0; i < 3; i++) {
      dir = path.resolve(dir, "..")
      candidates.push(path.join(dir, "drizzle"))
    }
  }
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "meta", "_journal.json"))) return dir
  }
  // 都没找到：返回默认值，让 migrator 抛它自己的错（信息更准确）
  return MIGRATIONS_FOLDER
}

/**
 * 读取并校验迁移 journal。
 *
 * 三种结果：
 * - 文件不存在 → 返回 null（调用方决定怎么处理）
 * - 文件存在但读不了 / 解析不了 → 记 warn 后返回 null。**不静默吞掉**：
 *   解析失败意味着这层校验形同虚设，必须让它可观测。
 * - 文件存在且结构异常（entries 不是数组、某条没有 when）→ **抛错**。
 *   否则后续 `journal.entries.filter(...)` 会抛一句与真实原因毫不相干的
 *   TypeError，进程以难查的堆栈退出——恰好是这个文件想避免的形态。
 *
 * ⚠️ 必须在 `migrate()` **之前**调用：drizzle 自己的
 * `readMigrationFiles()` 也会读同一份 journal，且不校验结构，
 * 结构坏掉时它会先抛 "journal.entries is not iterable"（一句与真实原因
 * 毫不相干的错）。先自己校验，才能给出可读的报错。
 */
function readJournal(folder: string): Journal | null {
  const p = path.join(folder, "meta", "_journal.json")
  if (!fs.existsSync(p)) return null
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(p, "utf-8"))
  } catch (err) {
    console.warn(`[migrate] 无法解析 ${p}，跳过未应用迁移检测：`, err)
    return null
  }
  if (typeof raw !== "object" || raw === null) {
    throw new Error(`迁移 journal 结构异常：${p} 不是对象`)
  }
  const entries = (raw as Journal).entries
  if (!Array.isArray(entries)) {
    throw new Error(`迁移 journal 结构异常：${p} 缺少 entries 数组`)
  }
  for (const e of entries) {
    if (typeof e?.when !== "number" || typeof e?.tag !== "string") {
      throw new Error(
        `迁移 journal 结构异常：${p} 中存在无 when/tag 的条目（${JSON.stringify(e)}）`,
      )
    }
  }
  return raw as Journal
}

/**
 * 找出「journal 里有、但数据库里没生效」的迁移。
 *
 * 判定用 **hash**（迁移文件内容的 sha256），不是 `when`。
 *
 * 背景：drizzle 的 migrator 判重用的是
 * `Number(lastDbMigration.created_at) < migration.folderMillis`
 * （见 `node_modules/drizzle-orm/sqlite-core/dialect.js` 的 `migrate()`，
 * drizzle-orm@0.45.x；判重依据是 `folderMillis`，即 journal 的 `when`）。
 * 也就是说：**只要一条迁移的 `when` 比库里已应用的最大 `when` 小，它会被静默跳过，
 * 不报错、不回滚**。触发条件在真实升级里并不罕见：
 *   - 生成迁移时机器时钟被回调 / 跨时区
 *   - cherry-pick 或手工合并两个分支的 journal
 *   - 手工编辑过 `meta/_journal.json`
 *
 * 一旦命中，升级后的代码访问新列会直接 `no such column`，
 * 而日志里一句错误都没有——这就是「功能不正常」最难查的形态。
 *
 * 用 hash 判定比用 `when` 判定多覆盖一个场景：**已应用的迁移文件被改动**
 * （`when` 不变、hash 变了）——`when` 判定看不见，hash 判定能看见。
 *
 * 覆盖范围（**不是**完备的一致性守卫，别误以为它能抓所有问题）：
 * - ✅ when 回退导致迁移被静默跳过
 * - ✅ 已应用的迁移文件事后被编辑
 * - ❌ journal 里缺条目但 .sql 还在（migrator 根本不会去跑它）
 * - ❌ .sql 文件丢失（migrator 自己会抛 "No file ... found"，走不到这里）
 * - ❌ 迁移 SQL 跑挂（migrator 中途抛错，register() 直接启动失败）
 */
function findUnappliedMigrations(
  folder: string,
  appliedHashes: Set<string>,
  journal: Journal | null,
): JournalEntry[] {
  const j = journal ?? readJournal(folder)
  if (!j) return []
  return j.entries.filter((e) => {
    const hash = hashMigrationFile(folder, e.tag)
    // 读不到 .sql 说明迁移文件缺失，migrator 阶段就会抛错，这里不重复报
    if (!hash) return false
    return !appliedHashes.has(hash)
  })
}

/** 计算迁移文件的 sha256（drizzle migrator 用的同一算法），读不到返回 null。 */
function hashMigrationFile(folder: string, tag: string): string | null {
  try {
    const sql = fs.readFileSync(path.join(folder, `${tag}.sql`))
    return crypto.createHash("sha256").update(sql).digest("hex")
  } catch {
    return null
  }
}

/** 读取库里已应用的迁移 hash（表不存在 = 全新库，返回空）。 */
function readAppliedHashes(): Set<string> {
  const sqlite = getSqlite()
  const tableExists = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'",
    )
    .get()
  if (!tableExists) return new Set()
  const rows = sqlite
    .prepare("SELECT hash FROM __drizzle_migrations")
    .all() as { hash: string }[]
  return new Set(rows.map((r) => String(r.hash)))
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
 *
 * 注意：只查**列是否存在**，不查列类型 / 默认值 / 索引 / 外键。
 * 手工补 SQL 时若类型或索引错了，这里查不出来。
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
 *
 * 并发前提：多实例共享同一个 SQLite 文件同时启动是**不支持**的用法。
 * drizzle 的 `migrate()` 把「跑 SQL + 记 __drizzle_migrations」包在一个事务里，
 * 所以并发时不会读到半提交状态；但第二个实例会在迁移行上撞 SQLITE_BUSY
 * （better-sqlite3 默认 busy_timeout=5000ms），或在自己的事务提交时失败。
 * 本项目的部署形态是单实例（容器 / 裸机各一份 SQLite），
 * 扩容到多副本共享同一数据卷前需要重新评估。
 */
export function runMigrations(): void {
  const folder = resolveMigrationsFolder()
  // 先校验 journal 结构，再交给 drizzle：drizzle 自己不校验，
  // 结构坏掉时它会抛 "journal.entries is not iterable" 这种难读的错。
  const journal = readJournal(folder)

  const db = getDb()
  migrate(db, { migrationsFolder: folder })

  const unapplied = findUnappliedMigrations(folder, readAppliedHashes(), journal)
  if (unapplied.length > 0) {
    const details = unapplied
      .map((e) => `${e.tag} (when=${e.when})`)
      .join(", ")
    const sqlFiles = unapplied.map((e) => `${e.tag}.sql`).join(", ")
    throw new Error(
      `数据库迁移未完整应用：${details}。\n` +
        `常见原因：该迁移的 when 时间戳小于库中已应用的最大时间戳，` +
        `drizzle migrator 会静默跳过（不报错）；` +
        `或已应用的迁移文件事后被改动（内容哈希对不上）。\n` +
        `修复前请先确认对应 SQL 是否已经在库里生效：\n` +
        `  - 已生效（只是 when 被写小了 / 哈希对不上）：` +
        `把 drizzle/meta/_journal.json 中这些条目的 when 改成大于已应用的最大值即可；\n` +
        `  - 未生效：在库里手工执行 ${sqlFiles} 的内容，` +
        `再向 __drizzle_migrations 插入一条 hash 为该文件 sha256、created_at 为当前毫秒时间戳的记录` +
        `（两者填错都会让下次启动再次报错）。\n` +
        `注意：手工补 SQL 不会校验列类型 / 默认值 / 索引 / 外键，` +
        `请用 PRAGMA table_info / .schema 复核结果。`,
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
