#!/usr/bin/env node
// 构建期断言：迁移目录必须完整。
//
// 为什么单独成文件而不是内联 `node -e "..."`：
//   ① 内联脚本经 /bin/sh -c 执行，双引号包裹时 journal 里的 tag 若含
//      `"` / 反引号 / `$(...)` 会被 shell 展开或截断——当前 tag 受控，
//      但这是白捡的拼接面。独立文件没有这层转义。
//   ② 校验逻辑可被本地与 CI 复用（见 tests/assert-migrations.test.ts）。
//
// 为什么不用 `test -f X || { ...; exit 1; } && Y`：
//   那条写法依赖 POSIX shell 的左结合与 exit 语义。真正绕过断言的路径是
//   **删掉块里的 exit 1**——块内最后一个命令返回 0 时 `&& Y` 继续执行，
//   Y 成功 → 整条 RUN 返回 0 → 断言被静默绕过。（把 exit 1 换成 false
//   反而不会绕过：false 的退出码非 0，整条 RUN 仍失败。）
//   本脚本内部自己 process.exit(1)，完全不依赖 shell 语义。
//
// 用法：node scripts/assert-migrations.mjs [drizzle 目录]
// 默认目录：/app/drizzle（镜像内布局）；本地可传参指向仓库的 drizzle/。
import fs from "node:fs"
import path from "node:path"

const dir = process.argv[2] || "/app/drizzle"
const journalPath = path.join(dir, "meta", "_journal.json")

function fail(msg) {
  console.error(`错误：${msg}`)
  process.exit(1)
}

if (!fs.existsSync(journalPath)) {
  fail(`缺少 ${journalPath}（迁移目录没 COPY 进来？）`)
}

let journal
try {
  journal = JSON.parse(fs.readFileSync(journalPath, "utf-8"))
} catch (e) {
  fail(`${journalPath} 不是合法 JSON：${e.message}`)
}

if (!Array.isArray(journal.entries)) {
  fail("迁移 journal 缺少 entries 数组")
}

// 空 entries 也是「迁移目录不完整」：一条迁移都没有，启动时 migrator
// 同样找不到任何 .sql。这个项目永远有迁移（0000 起），空即异常。
if (journal.entries.length === 0) {
  fail("迁移 journal 的 entries 为空，一条迁移都没有")
}

const missing = journal.entries
  .filter((e) => !fs.existsSync(path.join(dir, `${e.tag}.sql`)))
  .map((e) => e.tag)
if (missing.length > 0) {
  fail(`缺失迁移 SQL: ${missing.join(", ")}`)
}

console.log(`迁移 SQL 完整: ${journal.entries.length} 条`)
