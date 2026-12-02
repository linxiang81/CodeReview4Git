import { describe, it, expect } from "vitest"
import fs from "node:fs"
import path from "node:path"
import { execFileSync } from "node:child_process"

/**
 * `scripts/assert-migrations.mjs` 的行为。
 *
 * 这是 Docker 构建期的断言：迁移目录不完整时让构建失败，而不是等到容器启动
 * 时 migrator 抛 "No file ./drizzle/000X_*.sql found"、进程退出。
 *
 * 单独成文件而不是内联 `node -e "..."` 的原因见脚本头部注释；这里顺带
 * 把「tag 里含 shell 特殊字符」也测了——内联写法经 /bin/sh -c 执行时会被
 * 展开或截断，独立文件没有这层转义。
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

function run(dir: string): { exit: number; out: string } {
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
    const r = run(path.join(REPO_ROOT, "drizzle"))
    expect(r.exit).toBe(0)
    expect(r.out).toMatch(/迁移 SQL 完整: \d+ 条/)
    expect(r.out).not.toMatch(/^0 条/)
  })

  it("缺 journal → 失败并给出可读信息", () => {
    const dir = makeDir("no-journal", null, [])
    const r = run(dir)
    expect(r.exit).toBe(1)
    expect(r.out).toMatch(/缺少/)
    expect(r.out).toMatch(/_journal\.json/)
  })

  it("journal 非法 JSON → 失败并给出可读信息", () => {
    const dir = makeDir("bad-json", "{ 不是 JSON", [])
    const r = run(dir)
    expect(r.exit).toBe(1)
    expect(r.out).toMatch(/不是合法 JSON/)
  })

  it("entries 不是数组 → 失败", () => {
    const dir = makeDir("no-entries", JSON.stringify({ version: "7", entries: {} }), [])
    const r = run(dir)
    expect(r.exit).toBe(1)
    expect(r.out).toMatch(/缺少 entries 数组/)
  })

  it("entries 为空数组 → 失败（一条迁移都没有 = 目录不完整）", () => {
    const dir = makeDir("empty-entries", JSON.stringify({ version: "7", entries: [] }), [])
    const r = run(dir)
    expect(r.exit).toBe(1)
    expect(r.out).toMatch(/为空/)
  })

  it("缺 .sql → 失败并列出缺失的 tag", () => {
    const dir = makeDir("missing-sql", ENTRIES_ONE, [])
    const r = run(dir)
    expect(r.exit).toBe(1)
    expect(r.out).toMatch(/缺失迁移 SQL/)
    expect(r.out).toMatch(/0000_a/)
  })

  it("完整 → 成功", () => {
    const dir = makeDir("complete", ENTRIES_ONE, ["0000_a.sql"])
    const r = run(dir)
    expect(r.exit).toBe(0)
    expect(r.out).toMatch(/迁移 SQL 完整: 1 条/)
  })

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
    const r = run(dir)
    expect(r.exit).toBe(1)
    // 报错里应原样出现 tag，说明没被 shell 改写
    expect(r.out).toMatch(/a`whoami`\.sql/)
  })
})
