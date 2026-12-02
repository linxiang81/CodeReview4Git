import { describe, it, expect } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { execFileSync } from "node:child_process"
import { checkMigrationsDir } from "../scripts/assert-migrations.mjs"

/**
 * `scripts/assert-migrations.mjs` 的行为。
 *
 * 这是 Docker 构建期的断言：迁移目录不完整时让构建失败，而不是等到容器启动
 * 时 migrator 抛 "No file ./drizzle/000X_*.sql found"、进程退出。
 *
 * 单独成文件而不是内联 `node -e "..."` 的原因见脚本头部注释；这里顺带
 * 把「tag 里含 shell 特殊字符」也测了——内联写法经 /bin/sh -c 执行时会被
 * 展开或截断，独立文件没有这层转义。
 *
 * 大部分用例直接调用导出的 checkMigrationsDir()，不必每次起一个 node 进程
 * （Windows 上单次进程启动约 1.5s，10 个用例就是 15s，会拖垮并行测试的整体
 * 超时）。只有「脚本作为命令行执行」这条路径才真的起进程。
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "..")
const SCRIPT = path.join(REPO_ROOT, "scripts", "assert-migrations.mjs")
const TMP = path.join(REPO_ROOT, ".test_assets", "assert-migrations")

function makeDir(name: string, journal: string | null, sqls: string[]): string {
  const dir = path.join(TMP, name)
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(path.join(dir, "meta"), { recursive: true })
  if (journal !== null) {
    fs.writeFileSync(path.join(dir, "meta", "_journal.json"), journal)
  }
  for (const s of sqls) {
    fs.writeFileSync(path.join(dir, s), "CREATE TABLE x (id int);")
  }
  return dir
}

/** 直接调用脚本导出的校验函数 */
function check(dir: string): string | null {
  return checkMigrationsDir(dir)
}

/** 真正把脚本当命令行跑一次（验证退出码与输出） */
function runCli(dir: string): { exit: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, dir], { encoding: "utf-8" })
    return { exit: 0, out: out.trim() }
  } catch (e) {
    const err = e as { status?: number; stderr?: string }
    return { exit: err.status ?? -1, out: (err.stderr ?? "").trim() }
  }
}

const ENTRIES_ONE = JSON.stringify({
  version: "7",
  dialect: "sqlite",
  entries: [{ idx: 0, version: "6", when: 1, tag: "0000_a", breakpoints: true }],
})

describe("构建期迁移断言脚本", () => {
  it("仓库自身的 drizzle/ 通过断言", () => {
    const r = check(path.join(REPO_ROOT, "drizzle"))
    expect(r).toBeNull()
  })

  it("缺 journal → 失败并给出可读信息", () => {
    const dir = makeDir("no-journal", null, [])
    const r = check(dir)
    expect(r).toMatch(/缺少/)
    expect(r).toMatch(/_journal\.json/)
  })

  it("journal 非法 JSON → 失败并给出可读信息", () => {
    const dir = makeDir("bad-json", "{ 不是 JSON", [])
    expect(check(dir)).toMatch(/不是合法 JSON/)
  })

  it("entries 不是数组 → 失败", () => {
    const dir = makeDir("no-entries", JSON.stringify({ version: "7", entries: {} }), [])
    expect(check(dir)).toMatch(/缺少 entries 数组/)
  })

  it("entries 为空数组 → 失败（一条迁移都没有 = 目录不完整）", () => {
    const dir = makeDir("empty-entries", JSON.stringify({ version: "7", entries: [] }), [])
    expect(check(dir)).toMatch(/为空/)
  })

  it("缺 .sql → 失败并列出缺失的 tag", () => {
    const dir = makeDir("missing-sql", ENTRIES_ONE, [])
    const r = check(dir)
    expect(r).toMatch(/缺失迁移 SQL/)
    expect(r).toMatch(/0000_a/)
  })

  it("完整 → 通过", () => {
    const dir = makeDir("complete", ENTRIES_ONE, ["0000_a.sql"])
    expect(check(dir)).toBeNull()
  })

  it("journal 不是对象（null / 数字 / 字符串）→ 失败并给出可读信息", () => {
    // JSON.parse 可以合法返回 null（文件内容就是 "null"）或数字/字符串。
    // 直接访问 journal.entries 会抛 TypeError，只留一长串原始 stack。
    const cases: [string, string][] = [
      ["journal-null", "null"],
      ["journal-number", "42"],
      ["journal-string", '"hello"'],
    ]
    for (const [name, content] of cases) {
      const dir = makeDir(name, content, [])
      const r = check(dir)
      expect(r, `${name} 应失败`).toBeTruthy()
      expect(r).toMatch(/不是对象/)
    }
  })

  it("entry 缺 tag / 是 null / tag 类型不对 → 失败并给出可读信息", () => {
    // 这些情况原来会在 filter 里访问 e.tag 抛 TypeError，定位体验差。
    const cases: [string, string][] = [
      ["entry-null", JSON.stringify({ version: "7", entries: [null] })],
      ["entry-no-tag", JSON.stringify({ version: "7", entries: [{ idx: 0, when: 1 }] })],
      ["entry-tag-number", JSON.stringify({ version: "7", entries: [{ when: 1, tag: 123 }] })],
      ["entry-tag-empty", JSON.stringify({ version: "7", entries: [{ when: 1, tag: "" }] })],
    ]
    for (const [name, content] of cases) {
      const dir = makeDir(name, content, [])
      const r = check(dir)
      expect(r, `${name} 应失败`).toBeTruthy()
      expect(r).toMatch(/缺少合法的 tag/)
    }
  })

  it("命令行执行：失败时退出码非 0 且输出可读信息", () => {
    const dir = makeDir("cli-fail", ENTRIES_ONE, [])
    const r = runCli(dir)
    expect(r.exit).toBe(1)
    expect(r.out).toMatch(/缺失迁移 SQL/)
    expect(r.out).not.toMatch(/TypeError/)
    // 真起一个 node 进程约 1.5s，并行跑时更慢，给足超时
  }, 30_000)

  it("命令行执行：成功时退出码 0", () => {
    const dir = makeDir("cli-ok", ENTRIES_ONE, ["0000_a.sql"])
    const r = runCli(dir)
    expect(r.exit).toBe(0)
    expect(r.out).toMatch(/迁移 SQL 完整: 1 条/)
  }, 30_000)

  it("tag 含 shell 特殊字符时不会被展开或截断", () => {
    // 内联 node -e "..." 经 /bin/sh -c 执行时，双引号里的反引号会被当命令替换
    const dir = makeDir(
      "shell-injection",
      JSON.stringify({
        version: "7",
        entries: [{ idx: 0, version: "6", when: 1, tag: "a`whoami`.sql" }],
      }),
      [],
    )
    const r = check(dir)
    expect(r).toMatch(/a`whoami`\.sql/)
  })
})
