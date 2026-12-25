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
import { pathToFileURL, fileURLToPath } from "node:url"

/**
 * 校验结果。
 *
 * @typedef {{ ok: true, count: number } | { ok: false, error: string }} CheckResult
 */

/**
 * 校验迁移目录。
 *
 * 抽成函数有两个原因：
 *   ① 让测试直接调用，不必每次都起一个 node 进程（Windows 上单次进程启动
 *      约 1.5s，10 个用例就是 15s，会拖垮并行测试的整体超时）。
 *   ② 返回结构化结果（含条目数），CLI 分支直接复用，不必二次读文件。
 *
 * @param {string} dir 迁移目录（含 meta/_journal.json）
 * @returns {CheckResult}
 */
export function checkMigrationsDir(dir) {
  const journalPath = path.join(dir, "meta", "_journal.json")

  if (!fs.existsSync(journalPath)) {
    return { ok: false, error: `缺少 ${journalPath}（迁移目录没 COPY 进来？）` }
  }

  let journal
  try {
    journal = JSON.parse(fs.readFileSync(journalPath, "utf-8"))
  } catch (e) {
    return { ok: false, error: `${journalPath} 不是合法 JSON：${e.message}` }
  }

  // JSON.parse 可以合法返回 null（文件内容就是 "null"），也可以返回数字/字符串
  // 等。直接访问 journal.entries 会抛 TypeError，只留一长串原始 stack，
  // 定位体验差。先判类型，再走可读的报错路径。
  if (typeof journal !== "object" || journal === null) {
    return {
      ok: false,
      error: `${journalPath} 不是对象（内容是 ${JSON.stringify(journal)}）`,
    }
  }

  if (!Array.isArray(journal.entries)) {
    return { ok: false, error: "迁移 journal 缺少 entries 数组" }
  }

  // 空 entries 也是「迁移目录不完整」：一条迁移都没有，启动时 migrator
  // 同样找不到任何 .sql。这个项目永远有迁移（0000 起），空即异常。
  if (journal.entries.length === 0) {
    return { ok: false, error: "迁移 journal 的 entries 为空，一条迁移都没有" }
  }

  // 每条 entry 必须有非空字符串 tag，且 tag 不能含路径分隔符或父目录引用。
  //
  // tag 会被拼成 `${tag}.sql` 再 path.join(dir, ...) 去做 existsSync。若 tag 含
  // `../`，探测路径会**逃出迁移目录**——实测 `../outside` 会命中目录外的同名
  // 文件并被误判为「存在」，断言因此失效。journal 虽然受控，但这里本来就是
  // 防御点，顺手把越界一起挡掉。
  for (const [i, e] of journal.entries.entries()) {
    if (typeof e !== "object" || e === null || typeof e.tag !== "string" || !e.tag) {
      return {
        ok: false,
        error: `迁移 journal 的第 ${i + 1} 条 entry 缺少合法的 tag（${JSON.stringify(e)}）`,
      }
    }
    // 显式匹配两种分隔符：POSIX 下 path.basename 不把 `\` 当分隔符，
    // 只靠它会让 `..\outside` 漏网（Windows 上能拦、Linux 上拦不住），
    // 而 journal 是跨平台产物，两种写法都必须拒绝。
    if (
      e.tag !== path.basename(e.tag) ||
      /[\\/]/.test(e.tag) ||
      e.tag === "." ||
      e.tag === ".."
    ) {
      return {
        ok: false,
        error:
          `迁移 journal 的第 ${i + 1} 条 entry 的 tag 含路径分隔符或父目录引用` +
          `（${JSON.stringify(e.tag)}），会越出迁移目录`,
      }
    }
  }

  const missing = journal.entries
    .filter((e) => !fs.existsSync(path.join(dir, `${e.tag}.sql`)))
    .map((e) => e.tag)
  if (missing.length > 0) {
    return { ok: false, error: `缺失迁移 SQL: ${missing.join(", ")}` }
  }

  return { ok: true, count: journal.entries.length }
}

/**
 * 判断当前模块是不是被当作命令行直接执行。
 *
 * 两侧都做 realpath 归一化：只归一化一侧会导致**通过符号链接调用时不命中**
 * （argv[1] 归一化成真实目标，import.meta.url 保留链接路径，比较不等 →
 * 断言被静默跳过、脚本退出 0）。大小写不敏感文件系统上的大小写差异同理。
 *
 * realpathSync 可能抛（argv[1] 指向不存在的文件、悬空符号链接等）——**必须
 * try/catch**：这个判定在模块顶层执行，抛出会让**导入方整个崩溃**，
 * 而不是走校验函数的正常报错路径。出错时按「非直接运行」处理。
 */
function isDirectRun() {
  try {
    if (!process.argv[1]) return false
    const argvReal = fs.realpathSync(process.argv[1])
    const selfReal = fs.realpathSync(fileURLToPath(import.meta.url))
    return pathToFileURL(argvReal).href === pathToFileURL(selfReal).href
  } catch {
    // argv[1] 不存在 / 不可读 / 悬空链接 —— 无法判定，视为非直接运行
    return false
  }
}

// 直接运行时才做断言（被 import 时只导出函数）
if (isDirectRun()) {
  const dir = process.argv[2] || "/app/drizzle"
  const result = checkMigrationsDir(dir)
  if (!result.ok) {
    console.error(`错误：${result.error}`)
    process.exit(1)
  }
  console.log(`迁移 SQL 完整: ${result.count} 条`)
}
