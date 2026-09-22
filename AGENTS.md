<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## 测试环境

开发与验证测试时，以 `docs/test-environments.md`（该文件已在 `.gitignore` 排除，不入库）为指引：按其记录的环境地址、默认端口与调试流程（`npm run dev`，启用热加载）进行测试。

若发现测试环境本身有问题（服务无法访问、凭据失效、端口/网关异常等），**通知团队**处理，但**不要阻碍其他测试**：继续执行不依赖该问题的其余测试项，并在结果中明确标注受阻项与原因。

## 测试生成物

**测试生成物**（截图、临时脚本、验证产物、导出文件等）一律放在 `.test_assets/` 目录下（已在 `.gitignore` 排除，不入库），**不得放在仓库根目录或其他入库路径**，以免污染 git 工作树、被误提交。例如使用 Playwright/截图工具时，输出文件名须带 `.test_assets/` 前缀（如 `.test_assets/<name>.png`）。
