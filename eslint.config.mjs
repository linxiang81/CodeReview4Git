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
  ]),
]);

export default eslintConfig;
