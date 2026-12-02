import path from "node:path"
import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
    },
  },
  test: {
    // 排除构建产物。
    //
    // vitest 的默认 exclude 只有 `**/node_modules/**` 与 `**/.git/**`，不含 `.next/`。
    // 而 Next 会把 tsconfig `include` 覆盖到的每个 .ts 都当作需要 tracing 的
    // 源文件（实测 src/db/probe.test.ts 也会被跟进去），于是测试文件会被 COPY
    // 进 .next/standalone/src/。不排除的话，`npm test` 会把
    // `.next/standalone/src/` 下的测试文件也当成测试跑一遍，在错误的工作目录下
    // 失败（cwd 不是仓库根，迁移目录找不到），报出一堆与代码无关的失败。
    //
    // 注：Next 的 `outputFileTracingExcludes` 救不了这个——它在 Windows 上无效
    // （内部用 path.join 拼绝对路径得到反斜杠，picomatch 的 `**` 跨不过去，
    // 实测所有 pattern 都 match=false）。所以根治办法是**测试文件不放 src/ 下**，
    // 见 tests/ 目录与 tests/build-hygiene.test.ts 的守卫。
    exclude: [
      "**/node_modules/**",
      "**/.git/**",
      "**/.next/**",
      "**/dist/**",
      "**/out/**",
      "**/coverage/**",
    ],
  },
})
