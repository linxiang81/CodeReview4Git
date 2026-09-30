import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // 站点克隆的项目仓库（含第三方源码），不参与本站 lint/构建
    "data/**",
    // Agent Manager worktree 副本，不参与本站 lint/构建
    ".kilo/**",
    // 验证期临时脚本与产物（已 gitignore），不属于站点代码
    ".test_assets/**",
  ]),
  {
    // standalone 模式的启动包装：运行在 node 里的 CJS 垫片，必须 require Next 生成的
    // server.js（它自身就是 CJS），不是站点源码，走不到 bundler/tsconfig。
    files: ["standalone-entry.js"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
]);

export default eslintConfig;
