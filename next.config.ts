import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  async redirects() {
    return [{ source: "/weekly", destination: "/reports", permanent: false }];
  },
};

export default nextConfig;
