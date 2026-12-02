import { describe, it, expect } from "vitest"
import fs from "node:fs"
import path from "node:path"

/**
 * 构建产物卫生检查。
 *
 * 背景（实测结论）：Next/Turbopack 在生成 standalone 产物时，会把
 * **instrumentation 依赖链所在目录的整个内容**原样 COPY 进去——
 * 不只是 .ts，连同同目录的 .txt 也会被带走。
 *
 * `src/instrumentation.ts` → `@/db/migrate` → `@/db` → `@/db/schema`，
 * 于是 `src/db/` 整个目录都进了 `.next/standalone/src/db/`。
 * 后果：
 *   - 生产镜像里混进测试代码（信息泄露 + 体积）
 *   - vitest 的默认 exclude 不含 `.next/`，`npm test` 会把
 *     `.next/standalone/src/db/*.test.ts` 也当测试跑一遍。那份副本的
 *     cwd 不是仓库根，迁移目录找不到，报出一堆与代码无关的失败。
 *
 * （`src/lib/` 不受影响——它不在 instrumentation 的依赖链上。）
 *
 * 根治办法是**测试文件不放 src/db/ 下**。Next 的
 * `outputFileTracingExcludes` 救不了：它在 Windows 上无效（内部用 path.join
 * 拼绝对路径得到反斜杠，picomatch 的 `**` 跨不过去，实测所有 pattern 都
 * match=false）。
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "..")
const SRC_DIR = path.join(REPO_ROOT, "src")

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

describe("构建产物卫生", () => {
  it("instrumentation 依赖链目录（src/db）里没有测试文件", () => {
    // 只查 src/db：它挂在 instrumentation 的依赖链上，会被整目录 COPY 进产物。
    // src/lib 等目录不在依赖链上，实测不会被 tracing（里面的既有测试文件安全）。
    const dbDir = path.join(SRC_DIR, "db")
    const offenders = walk(dbDir)
      .filter((f) => /\.test\.(ts|tsx)$/.test(f))
      .map((f) => path.relative(REPO_ROOT, f))

    expect(
      offenders,
      `src/db/ 下不允许有测试文件，请移到 tests/：\n${offenders.join("\n")}` +
        `\n原因：instrumentation 的依赖链目录（src/db）会被 Next 整目录 COPY 进 ` +
        `.next/standalone/，测试代码会进生产镜像，且 vitest 会重复执行它们。`,
    ).toEqual([])
  })

  it("已构建的 standalone 产物里没有测试文件", () => {
    const standalone = path.join(REPO_ROOT, ".next", "standalone")
    // 没构建过就跳过（CI 上可能是先跑测试后构建）
    if (!fs.existsSync(standalone)) return

    // 只扫 src/ 目录：instrumentation 的依赖链目录（src/db）是唯一会被
    // 整目录 COPY 进产物的源码目录；node_modules 下的 .test.js 是第三方
    // 产物，不归本项目管。全量扫 40MB 的 standalone 会超时。
    const srcInStandalone = path.join(standalone, "src")
    const offenders = walk(srcInStandalone)
      .filter((f) => /\.test\.(ts|tsx|js|mjs)$/.test(f))
      .map((f) => path.relative(REPO_ROOT, f))

    expect(
      offenders,
      `standalone 产物里混进了测试文件：\n${offenders.join("\n")}`,
    ).toEqual([])
  })
})
