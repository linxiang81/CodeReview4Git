import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // dev server 默认只允许 localhost 访问 dev-only 端点（HMR WS 等）；
  // 非 localhost 主机访问时 WS 被拒 → turbopack dev 不 hydrate → 登录表单退化为原生 GET → 弹回登录页
  allowedDevOrigins: ["dev-host", "dev-code-review.example.com"],
  async redirects() {
    return [{ source: "/weekly", destination: "/reports", permanent: false }];
  },
};

export default nextConfig;
