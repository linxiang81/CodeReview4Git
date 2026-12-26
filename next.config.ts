import { PHASE_PRODUCTION_BUILD } from "next/constants";
import type { NextConfig } from "next";
import { BUILD_TIME_FALLBACK } from "./src/lib/version";

const allowedDevOrigins = (process.env.ALLOWED_DEV_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

/** 东八区编译时间 `YYYY-MM-DD HH:mm:ss`（不依赖运行环境时区）。 */
function formatBuildTimeUtc8(date: Date): string {
  return new Date(date.getTime() + 8 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 19)
    .replace("T", " ");
}

const nextConfig = (phase: string): NextConfig => ({
  // 编译时间只在生产构建（npm run build / next build）时取值；
  // 开发/调试运行（next dev 等）使用与 version.ts 共用的回退值 "0"。
  // Next 会把该值在构建期内联进产物，运行期不再依赖 phase 分支。
  env: {
    NEXT_PUBLIC_BUILD_TIME:
      phase === PHASE_PRODUCTION_BUILD ? formatBuildTimeUtc8(new Date()) : BUILD_TIME_FALLBACK,
  },
  // dev server 默认只允许 localhost 访问 dev-only 端点（HMR WS 等）；
  // 非 localhost 主机访问时 WS 被拒 → turbopack dev 不 hydrate → 登录表单退化为原生 GET → 弹回登录页
  allowedDevOrigins,
  // 声明本仓库的 Next 升级由 agent 流程执行（`next upgrade --agent=security`），
  // 便于 Next 识别升级来源并跳过交互式确认。
  experimental: {
    agentUpgrade: "security",
  },
  // 生产镜像只打包 tracing 出的运行时文件（.next/standalone + .next/static + public），
  // 不再把整份 node_modules（465MB）与完整 .next（99MB）塞进镜像。运行期入口由
  // Dockerfile 覆写成 standalone-entry.js 包装 Next 生成的 server.js。
  output: "standalone",
  // shiki 默认走 oniguruma 引擎，其 wasm 用计算路径从 dist/onig.wasm 加载，
  // @vercel/nft 静态分析追不到；漏掉只在运行到报告页高亮时才炸，故显式纳入 tracing。
  //
  // drizzle 迁移 SQL 同理：`src/db/migrate.ts` 用 `migrationsFolder: "./drizzle"`，
  // migrator 运行期 readdirSync + readFileSync 拼出的路径是动态的，NFT 只能静态跟到
  // `drizzle/meta/*.json`，`.sql` 一个都跟不到。漏了就启动即报
  // "No file ./drizzle/0000_*.sql found in ./drizzle folder"，容器直接起不来。
  // Dockerfile 的 `COPY --from=builder /app/drizzle ./drizzle` 也做同样的事，
  // 两条独立通路都留着：任一条失效都不会让迁移目录消失。
  outputFileTracingIncludes: {
    "/*": [
      "./node_modules/shiki/dist/onig.wasm",
      "./drizzle/**/*.sql",
      "./drizzle/meta/_journal.json",
    ],
  },
  async redirects() {
    return [{ source: "/weekly", destination: "/reports", permanent: false }];
  },
});

export default nextConfig;
