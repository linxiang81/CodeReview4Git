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

## 文档分工

写文档前先分清读者，避免把实现细节塞进使用者文档：

| 文件 | 读者 | 内容 |
| --- | --- | --- |
| `README.md` | 使用者 / 部署者 | 功能、前置要求、`.env`、启动、LLM 配置、Docker 入口、安全说明 |
| `docker/README.md` | 部署者 | 镜像构建与运行、compose、卷与备份、镜像内置 OCR、故障排查 |
| `docs/p0-findings.md` | 开发者 | 环境实测结论（repoDir 映射规则、网络方向、OCR 参数等） |
| `AGENTS.md`（本文件） | 开发者 / agent | 仓库结构、实现要点与踩坑、E2E 自测脚本、测试约定 |

## 仓库结构

```
src/
  app/
    (app)/            # 登录后页面：仪表盘 / 项目 / 审核 / 代码提交 / LLM 配置 / 通知配置 / 设置 / 用户
    api/              # REST API（auth、projects、reviews、webhook、settings、reports…）
    login|change-password/
  components/         # UI 组件
  db/                 # Drizzle schema 与迁移
  lib/                # 业务库（worker、crypto、git、platforms、notify、notification-configs、reports、settings…）
  proxy.ts            # 会话门禁（原 middleware，Next 16 更名 proxy）
  instrumentation.ts  # 启动钩子：迁移、admin 初始化、worker、cron
server.js             # 本机（npm run dev / npm start）用的自定义 Node server，Keep-Alive 调优
standalone-entry.js   # 容器启动包装：包住 Next 生成的 standalone server.js，补回同样的 Keep-Alive 约定
drizzle/              # 生成的 SQL 迁移
scripts/e2e-gitea.mjs # Gitea 全链路自测
docs/p0-findings.md   # 环境实测结论
```

启动入口有两套，别混：`server.js` 走 `next({ dev })` 完整构建（本机开发与 `npm start`）；镜像里走 `standalone-entry.js`，它包装 Next 生成的 `.next/standalone/server.js`（那份产物里没有本项目 `server.js` 的两条 HTTP 约定）。

## 实现要点（踩坑记录）

- **shiki 服务端高亮与双主题**：报告代码块用 shiki 在服务端预渲染（模块级单例 highlighter，常用语言集，未映射扩展名回退 `text`）；`defaultColor: false` 输出 `--shiki-light/--shiki-dark` CSS 变量，`globals.css` 按 `.dark` class 切换配色，行号用 `.line` 伪元素 counter 实现。shiki 默认 oniguruma 引擎运行期才从 `node_modules/shiki/dist/onig.wasm` 加载，`@vercel/nft` 追不到，靠 `next.config.ts` 的 `outputFileTracingIncludes` 显式纳入
- **shiki 内联底色要靠 `rootStyle: false` 去掉**：`defaultColor: false` 只管 token span 的颜色，`<pre class="shiki">` 仍会输出内联 `style="background-color:#fff;--shiki-light-bg:#fff;..."`，CSS 无法覆盖内联样式，任何外层语义底色都会被它盖掉（表现为"原页有色、这里没色"）。`highlight()` 因此必须传 `rootStyle: false`，底色改由 `.report-code` 容器控制；`--shiki-*-bg` 变量随之无引用，可一并从 CSS 删除
- **OCR_LLM_URL**：OpenAI 兼容模式使用 base 形式（`https://host/v1`），无需 `/chat/completions` 后缀。使用者侧的说法已写进 `README.md`「LLM 配置」
- **repoDir 映射**：OCR sessions 目录名规则为绝对路径 `:` → `_`、路径分隔符 → `-`（如 `C:\a\b` → `C_a-b`），详见 `src/lib/slug.ts`
- **自定义 server 与 Keep-Alive**：Node 默认 `keepAliveTimeout=5s`，平台 webhook 客户端（Go）复用空闲连接会产生竞态导致投递丢失；本站强制 `Connection: close` 并调大超时（容器路径靠 `KEEP_ALIVE_TIMEOUT` 与 `standalone-entry.js`，见 `docker/README.md`）
- **drizzle 迁移与 cwd**：`migrationsFolder: "./drizzle"` 是 cwd 相对路径，standalone 产物里 tracing 只跟到 `drizzle/meta/*.json`，`.sql` 必须由 Dockerfile 整份 `COPY`
- **MiniMax-M2.7 等思考模型**：LLM 输出可能以 `<think>...</think>` 开头
- **OCR 退出码不能当成功依据**：OCR v1.14.6 起，partial（部分文件因超时/供应商错误失败）也以**非 0** 退出（v1.12.10 只在"全部失败"时非 0），但报告已完整落盘。worker 按 `manifest.terminal_state` 判可用性（`isUsableOcrReport`），partial 记 success 并把失败详情写进 `errorMessage`；**不要改回 `result.code === 0`**，否则部分超时会丢掉已生成的评论（报告页要求 `status === "success"` 才渲染）
- **`--timeout` 是每个子任务组的预算**，实际值 = 传入值 × effort 的 review rounds（medium=2），所以站点传 120 = 每组 240 分钟；app 层另有一道 `timeoutMin + 5` 分钟的硬杀（`taskkill /T /F`），硬杀后 OCR 的原子写不提交，报告会缺失并残留 `.ocr-out-*` 临时文件
- **通知配置（notification_configs）**：可复用的钉钉/飞书机器人，一条 = 一个平台；`webhook_url_enc` 与 `secret_enc` 都加密存储且**不回显**（编辑时留空 = 保持不变，列表只给 host + 尾 6 位脱敏预览）。使用处是多选：`project_notify_configs`（项目 ↔ 配置）与 `system_notify_configs`（scope=`report`/`alert` ↔ 配置），**全不选 = 不通知**。停用（`enabled=0`）的配置仍要显示在选择列表里（标注「已停用」），只是发送时跳过——**不静默清空绑定**

## E2E 自测脚本

```bash
node scripts/e2e-gitea.mjs
# 可用环境变量覆盖：GITEA_URL / GITEA_TOKEN / GITEA_USER / SITE_URL / SITE_ADMIN / SITE_PASS / E2E_REPO
```

脚本覆盖：创建 Gitea 仓库 → 站点添加项目（自动克隆 + webhook 注册）→ 多场景推送（普通 / 合并 / 纯 gitlink）→ 队列审核 → 站内报告页 → 通知内容 → 手动分支比较 → 代码提交手动推送。测试实例地址与凭据见 `docs/test-environments.md`；它会真的在 Gitea 上建仓并推送，只对测试实例使用。
