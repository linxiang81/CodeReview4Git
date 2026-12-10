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
 * 判断当前是否跑在 standalone 产物里。
 *
 * 首选 `__NEXT_PRIVATE_STANDALONE_CONFIG`：Next 在 standalone 启动时于
 * `.next/standalone/server.js` 顶部注入它（`node_modules/next/dist/build/utils.js`
 * 的 `writeAppDependencies` / `next/dist/server/config.js` 读取它），
 * 时序上早于 instrumentation 的 register()，当前版本（Next 16.4.6）正确。
 *
 * ⚠️ 它是**私有 API**（下划线前缀 = 无稳定性承诺）。Next 大版本升级后可能改名
 * 或移除，届时向上探测会静默失效（候选只剩 ./drizzle），migrator 抛
 * "Can't find meta/_journal.json file" 且看不出根因是「standalone 标记消失」。
 * 故保留第二判据：cwd 的形状。standalone 的 server.js 会
 * `process.chdir(__dirname)`，所以 cwd 末段是 `standalone`、上级是 `.next`。
 * 这个判据不依赖任何 Next 私有变量，Next 改内部实现也不受影响。
 */
function isStandaloneRuntime(): boolean {
  if (process.env.__NEXT_PRIVATE_STANDALONE_CONFIG) return true
  const cwd = process.cwd()
  const base = path.basename(cwd)
  const parent = path.basename(path.dirname(cwd))
  return base === "standalone" && parent === ".next"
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
 * 候选策略：**只认 cwd 下的 drizzle**，外加一条**受 standalone 判据约束**的
 * 向上探测。
 *
 * - 不做无条件的向上探测：cwd 在项目根时 `../drizzle` 会指到仓库外的目录，
 *   开发机上恰好存在同名无关目录时会被误判成迁移目录并执行错误的迁移集。
 * - 向上探测只在 standalone 产物里才考虑——那里的迁移目录确实可能不在 cwd 下
 *   （镜像布局是 `/app/drizzle` + `/app/.next/standalone/server.js`，
 *   从 standalone 目录启动时需要往上找）。
 */
function resolveMigrationsFolder(): string {
  const candidates = [MIGRATIONS_FOLDER]
  if (isStandaloneRuntime()) {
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
 * 一条 journal 条目的落地状态。
 *
 * - `applied`：库里有对应的记录（created_at == 该条目的 when），且 hash 与
 *   当前文件一致 → 迁移确实跑过，文件也没被改动。
 * - `drifted`：库里有对应的记录，但 hash 与当前文件不一致 → 文件事后被改动。
 * - `missing`：库里没有 created_at == 该条目 when 的记录 → 迁移没跑过。
 */
type MigrationState = "applied" | "drifted" | "missing"

/**
 * 判定每条 journal 条目的落地状态。
 *
 * 身份认定用 **`when`**（drizzle 用 `folderMillis` = journal 的 when 作为
 * 迁移的身份，写进 `__drizzle_migrations.created_at`），再用 **hash** 校验
 * 内容有没有被改动过。
 *
 * 为什么不能只看 hash：journal 里两条不同 tag 的 .sql 内容完全相同（sha256
 * 相同）时，先应用的那条写入的 hash 会让后一条命中，后一条被误判为已应用。
 * 实测复现：已应用 when=3000 的 0000_a，再引入内容相同、when=500 的 0001_b
 * ——drizzle 静默跳过 0001_b（when 回退），而「只看 hash」会认为它已应用，
 * 造成假阴性。
 *
 * 为什么不能只看 when：看不到「已应用的迁移文件事后被改动」
 * （when 不变、hash 变了）。
 *
 * 覆盖范围（**不是**完备的一致性守卫，别误以为它能抓所有问题）：
 * - ✅ when 回退导致迁移被静默跳过（missing）
 * - ✅ 已应用的迁移文件事后被编辑（drifted）
 * - ❌ journal 里缺条目但 .sql 还在（migrator 根本不会去跑它）
 * - ❌ .sql 文件丢失（migrator 自己会抛 "No file ... found"，走不到这里）
 * - ❌ 迁移 SQL 跑挂（migrator 中途抛错，register() 直接启动失败）
 */
function classifyMigrations(
  folder: string,
  applied: AppliedMigrations,
  journal: Journal | null,
): Map<string, MigrationState> {
  const result = new Map<string, MigrationState>()
  const j = journal ?? readJournal(folder)
  if (!j) return result
  for (const e of j.entries) {
    const hash = hashMigrationFile(folder, e.tag)
    // 读不到 .sql 说明迁移文件缺失，migrator 阶段就会抛错，这里不重复报
    if (!hash) continue
    // 身份认定：drizzle 按 when（folderMillis）判重，写进 created_at。
    // 库里可能有多条同 when 的记录（手工补记等），取 hash 匹配的那条；
    // 同 when 的记录若 hash 都对不上，视为「该 when 已被占用但内容不同」→ drifted。
    const candidates = applied.byWhen.get(String(e.when)) ?? []
    if (candidates.length === 0) {
      result.set(e.tag, "missing")
    } else if (candidates.includes(hash)) {
      result.set(e.tag, "applied")
    } else {
      result.set(e.tag, "drifted")
    }
  }
  return result
}

/**
 * 计算迁移文件内容的 sha256（与 drizzle migrator 同一算法），读不到返回 null。
 *
 * 注：drizzle 写入库里的是**原始字节**的哈希，所以这里必须用原始字节
 * 才能与库里的值对上——不能对内容做归一化后再比。
 */
function hashMigrationFile(folder: string, tag: string): string | null {
  try {
    const sql = fs.readFileSync(path.join(folder, `${tag}.sql`))
    return crypto.createHash("sha256").update(sql).digest("hex")
  } catch {
    return null
  }
}

type AppliedMigrations = {
  /**
   * 已应用迁移：key = created_at（即 journal 的 when），value = 该 when 下所有
   * 记录的 hash 列表。
   *
   * 以 when 为 key 是因为 drizzle 的判重完全基于 when（`folderMillis`），
   * 一条迁移在库里的身份就是它的 when。用列表而非单值：手工补记可能留下
   * 多条同 when 的记录。
   */
  byWhen: Map<string, string[]>
}

/**
 * 读取库里已应用的迁移记录（表不存在 = 全新库，返回空集合）。
 *
 * 表结构已由 `assertMigrationsTableSchema()` 在 migrate() 之前校验过
 * （hash 列必然存在），这里直接读。
 */
function readAppliedMigrations(): AppliedMigrations {
  const empty: AppliedMigrations = { byWhen: new Map() }
  const sqlite = getSqlite()
  const tableExists = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'",
    )
    .get()
  if (!tableExists) return empty

  const rows = sqlite
    .prepare("SELECT created_at, hash FROM __drizzle_migrations")
    .all() as { created_at: number; hash: string }[]
  const byWhen = new Map<string, string[]>()
  for (const r of rows) {
    const key = String(r.created_at)
    const list = byWhen.get(key)
    if (list) list.push(String(r.hash))
    else byWhen.set(key, [String(r.hash)])
  }
  return { byWhen }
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
 * `__drizzle_migrations` 表必须有的列。
 *
 * drizzle 建的这张表是 `(id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)`。
 * `created_at` 存的是 journal 的 `when`（= drizzle 的 `folderMillis`，迁移的身份），
 * `hash` 存的是迁移文件内容的 sha256。**两列都要校验**：
 * 只查 hash 会让「有 hash 但缺 created_at」的表漏过去，下一步
 * `SELECT created_at, hash FROM ...` 就抛 "no such column: created_at"——
 * 正是这次重构想消除的「与真实根因无关的难读错误」。
 */
const REQUIRED_MIGRATION_COLUMNS = ["hash", "created_at"] as const

/**
 * 校验 `__drizzle_migrations` 表的结构（表存在时才查）。
 *
 * 极旧版本升级或手工建表的场景下可能缺列：
 *   - drizzle 自己的 migrator 会先 SELECT hash / created_at → 抛 "no such column: ..."
 *   - 我们的校验也会 SELECT → 同样抛这句
 * 两者都是与真实根因（旧表结构）毫无关联的错。故在 migrate() **之前**
 * 先查列，缺列时给出可读的提示。
 *
 * 表不存在 = 全新库，drizzle 会自己建，无需校验。
 */
function assertMigrationsTableSchema(): void {
  const sqlite = getSqlite()
  const tableExists = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'",
    )
    .get()
  if (!tableExists) return

  const columns = (
    sqlite.prepare("SELECT name FROM pragma_table_info('__drizzle_migrations')").all() as {
      name: string
    }[]
  ).map((c) => c.name)
  const missing = REQUIRED_MIGRATION_COLUMNS.filter((c) => !columns.includes(c))
  if (missing.length === 0) return

  throw new Error(
    `__drizzle_migrations 表缺少必需的列：${missing.join(", ")}` +
      `（现有列：${columns.join(", ") || "无"}）。\n` +
      `该表应由 drizzle 自动创建，结构为 (id, hash, created_at)，` +
      `其中 created_at 存迁移的 when（迁移身份）、hash 存迁移文件内容的 sha256。\n` +
      `若是手工建表或极旧版本残留：删掉这张表后重启，drizzle 会按新结构重建；` +
      `但已应用迁移的记录会丢失——drizzle 靠它判重，丢了会重跑所有迁移，` +
      `所以删表前请确认所有迁移都是幂等的（重复执行不报错）。`,
  )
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
/**
 * 把迁移期的「哨兵报错」翻译成可读提示。
 *
 * 0011_git_connections.sql 里有一条守卫语句：
 * 若存在「未归档、但没有 HTTPS 凭据」的项目（SSH 项目或异常数据），
 * 它会插入一行 password_enc=NULL 的哨兵来触发 NOT NULL 约束失败，
 * 从而中止整次迁移（drizzle 把所有迁移放在同一事务里，报错即整体回滚）。
 *
 * 原始报错是 'NOT NULL constraint failed: git_connections.password_enc'，
 * 完全看不出真实原因。这里翻译成能照着做事的提示。
 */
function translateMigrationError(e: unknown): unknown {
  const msg = e instanceof Error ? e.message : String(e)
  if (!/NOT NULL constraint failed: git_connections\.password_enc/.test(msg)) return e
  return new Error(
    "Git 连接迁移中止：数据库里存在「未归档、但没有 HTTPS 凭据」的项目。\n" +
      "这些项目的凭据无法迁移到 Git 连接表，且原来的凭据列会被删除——属于不可逆的数据丢失，故已中止迁移并回滚。\n" +
      "处理办法（二选一）：\n" +
      "  A. 把这些项目改成 HTTPS 认证（编辑项目后重新添加），或直接删除它们；\n" +
      "  B. 若它们已无用途，直接在数据库里执行：\n" +
      "     UPDATE projects SET deleted_at = datetime('now') \n" +
      "     WHERE deleted_at IS NULL AND password_enc IS NULL;\n" +
      "处理完再重启服务，迁移会自动重试。\n" +
      "排查用查询：SELECT id, name, git_url FROM projects \n" +
      "  WHERE deleted_at IS NULL AND password_enc IS NULL;",
  )
}

export function runMigrations(): void {
  const folder = resolveMigrationsFolder()
  // 先校验 journal 结构，再交给 drizzle：drizzle 自己不校验，
  // 结构坏掉时它会抛 "journal.entries is not iterable" 这种难读的错。
  const journal = readJournal(folder)
  // 同理，先校验迁移记录表的结构，否则 drizzle 会先抛 "no such column: hash"。
  assertMigrationsTableSchema()

  const db = getDb()
  try {
    migrate(db, { migrationsFolder: folder })
  } catch (e) {
    throw translateMigrationError(e)
  }

  const applied = readAppliedMigrations()
  const states = classifyMigrations(folder, applied, journal)
  const missing = (journal?.entries ?? []).filter((e) => states.get(e.tag) === "missing")
  const drifted = (journal?.entries ?? []).filter((e) => states.get(e.tag) === "drifted")

  /**
   * 三类问题的处理顺序：**missing（根因）→ drift（运行时会坏）→ drifted（告警）**。
   *
   * - missing 是**根因**：迁移压根没跑，库结构缺了这部分。此时先报 missing，
   *   因为它的报错最具体（指出哪条迁移、怎么修）；若先报 drift，运维看到的是
   *   「缺表 users」这种表象，得自己反推是哪条迁移没跑。
   * - drift 是**运行时会坏**的硬失败（缺列 → 运行期 500）。放在 drifted 告警
   *   **之前**：若先打「不影响运行」的告警、再撞上硬失败，运维很容易按告警
   *   文案误判为「告警无所谓」，从而忽略真正导致启动失败的是结构漂移。
   * - drifted 只是告警，不阻断（见下）。
   */
  if (missing.length > 0) {
    const lines: string[] = []
    lines.push(`数据库迁移未完整应用：${missing.map((e) => e.tag).join(", ")}。`)

    lines.push(
      `\n【根因 A：when 时间戳回退，迁移被 drizzle 静默跳过】` +
        `\n  ${missing.map((e) => `${e.tag} (when=${e.when})`).join(", ")}` +
        `\n  drizzle 的判重逻辑是「迁移的 when 必须大于库里已应用的最大 when」，` +
        `\n  小于则跳过且不报错（典型触发：时钟回调、cherry-pick 合并 journal、手工编辑）。` +
        `\n  修复（二选一，取决于该 SQL 是否已经在库里生效）：` +
        `\n    A1 SQL 已生效（库里有对应的表/列）：` +
        `\n       把 drizzle/meta/_journal.json 中该条目的 when 改成大于已应用的最大值即可。` +
        `\n    A2 SQL 未生效（库里查不到对应表/列）：` +
        `\n       先在库里手工执行 ${missing.map((e) => e.tag + ".sql").join(", ")} 的内容，` +
        `\n       再向 __drizzle_migrations 插入一条记录：` +
        `\n         created_at = 该条目的 when，hash = 该 .sql 文件内容的 sha256` +
        `\n       （两者填错都会让下次启动再次报错）。`,
    )

    lines.push(
      `\n注意：手工补 SQL 不会校验列类型 / 默认值 / 索引 / 外键，` +
        `请用 PRAGMA table_info / .schema 复核结果。`,
    )

    throw new Error(lines.join("\n"))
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

  /**
   * drifted（已应用的迁移文件事后被改动）**只告警，不阻断启动**。
   *
   * 理由：drizzle 的判重只看 `when`，`when` 没变就不会重跑这条迁移，
   * 库里的结构仍由当初执行的那份 SQL 决定——**文件内容变了不影响运行时功能**。
   * 实测：文件被改后 drizzle 不报错也不重跑，只有我们自己的检查会看到 hash 不符。
   *
   * 阻断它会造成不必要的运维中断：给已应用的迁移加一行注释、调整一下缩进，
   * 都会让 hash 变化，但这是完全无害的改动。而真正会影响运行时的
   * 「库结构与 schema.ts 不一致」（缺列 → 运行期 500）由上面的漂移检查硬拦。
   *
   * 告警里给出快速核验与对齐手段，让运维自行决定要不要处理。
   *
   * ⚠️ 注意措辞：漂移检查（findSchemaDrift）只查「列是否存在」，不查列类型 /
   * 默认值 / 索引 / 外键。所以「文件改了约束或列类型」这类改动既不会被漂移
   * 检查拦下、也不影响运行时——它是**静默通过**的，不会走到这条告警。
   */
  if (drifted.length > 0) {
    console.warn(
      [
        `[migrate] 警告：${drifted.length} 条已应用的迁移文件与库里的记录不一致（内容哈希对不上）：` +
          drifted.map((e) => `${e.tag} (when=${e.when})`).join(", "),
        `  这不影响运行：drizzle 按 when 判重，when 未变就不会重跑，库结构仍由当初执行的 SQL 决定。`,
        `  常见原因是事后给已应用的迁移加了注释或调整了格式。`,
        `  若确认库的现状与当前文件一致（PRAGMA table_info 核对），可手工对齐哈希消除告警：`,
        `    UPDATE __drizzle_migrations SET hash = '<当前 .sql 的 sha256>' WHERE created_at IN (${drifted
          .map((e) => e.when)
          .join(", ")});`,
        `  ⚠️ 不要改 journal 里的 when：改大会让 drizzle 认为该迁移未应用并重新执行，`,
        `     而它的 SQL 早已生效，重跑会撞 "table already exists"。`,
      ].join("\n"),
    )
  }
}
