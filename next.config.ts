import type { NextConfig } from "next";

const allowedDevOrigins = (process.env.ALLOWED_DEV_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const nextConfig: NextConfig = {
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
  outputFileTracingIncludes: {
    "/*": ["./node_modules/shiki/dist/onig.wasm"],
  },
  async redirects() {
    return [{ source: "/weekly", destination: "/reports", permanent: false }];
  },
};

export default nextConfig;
