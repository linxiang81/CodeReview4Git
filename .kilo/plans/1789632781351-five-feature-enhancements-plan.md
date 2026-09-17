# Plan: CodeReview4Git 五项功能增强

## Context

- 技术栈：Next.js 16 App Router（服务端组件）+ better-sqlite3 + drizzle-orm + vitest；`npm run dev/build/start` 经 `server.js` 启动。
- 所有时间以 UTC ISO 字符串存库（`src/lib/auth.ts:28` `nowIso()`），页面直接 `.replace("T"," ").slice(0,19)` 原样显示。
- OCR 审核结果 JSON 落盘 `data/reviews/{recordId}.json`（`review_records.report_path`），每条 comment 含 `severity`（high/medium/low）与 `category`（bug/security/performance/maintainability/other 等）。
- 迁移在启动时自动执行（`src/instrumentation.ts` → `runMigrations()` 读 `./drizzle`）。
- 用户规则：每个子功能完成后按 Conventional Commits 提交；不推送代码；完成后必须自测；仅核心功能建测试用例；仅做改动影响范围测试。

## 已确认决策（访谈结论）

1. **时区**：浏览器时区 + 客户端转换组件；范围=时间戳显示 + 审核记录 from/to 日期筛选边界（客户端把本地日期转成 UTC 边界提交）；周报/月报的周/月边界维持服务器本地时区（页面已有文案说明）。
2. **severity/category 统计**：worker 完成审核时聚合写入 DB 新列（drizzle 迁移）；推送消息加「严重度」「类别」两行（仅显示 >0 项）；审核列表页 + 自有 `/reviews/[id]` 详情页展示；OCR 报告查看器页（`/ocr-viewer/...`）完全不动。
3. **分页**：审核记录、用户、项目、LLM 配置四个列表页全加；每页条数可选 20/50/100（默认 20）；URL 参数 `page`/`pageSize`，服务端 `LIMIT/OFFSET + count(*)` 真分页；分页控件为链接跳转并保留筛选条件；`/api/reviews` 同步支持分页并返回 total；仪表盘「最近审核」（limit 8）不动。
4. **项目编辑**：新增编辑弹窗；`name` 一律只读、`gitUrl` 一律只读（未克隆也锁定，改地址需删除重建）；其余全部可编辑（认证方式、用户名/密码/SSH 私钥、平台、API 地址、默认分支、LLM、启用状态）；外部「重注册 webhook」按钮移除，webhook 管理并入编辑弹窗：完整回调地址（含真实 secret）+ 复制按钮 + 已注册状态 + 重注册/注销操作。
5. **密码重置**：管理员可重置任何他人（含其他管理员），自己行禁用（走个人页修改密码）；重置弹窗需输入目标用户名且完全一致才允许（UI 门禁 + 服务端二次校验）；服务端生成 12 位随机密码（大小写+数字+安全符号，剔除 0O1lI 易混字符），明文仅在响应中返回一次，弹窗展示并提供复制；置 `mustChangePassword=true` 并吊销该用户全部会话。

## 实施任务（按序，每步一个 commit）

### 1. feat(timezone): 用户时区显示与日期筛选
- 新建 `src/components/local-time.tsx`（client）：服务端渲染 UTC 原文兜底（`suppressHydrationWarning`），挂载后用 `Intl.DateTimeFormat` 按浏览器时区渲染；支持 datetime 与 date-only 两种形态。
- 替换原始显示处：仪表盘 `src/app/(app)/page.tsx:125`、审核列表 `src/app/(app)/reviews/page.tsx:223`、审核详情 `src/app/(app)/reviews/[id]/page.tsx:124-126`（queued/started/finished 三处）、用户列表 `src/app/(app)/users/page.tsx:78`（date-only）。
- 审核记录筛选：日期输入改为小型 client 组件，提交时按浏览器时区把「本地 00:00–23:59」换算为 UTC ISO 边界，以 `fromUtc`/`toUtc` 参数提交；服务端（`reviews/page.tsx` 与 `/api/reviews`）优先使用 `fromUtc`/`toUtc`，保留旧 `from`/`to`（date-only，UTC 语义）作 API 兼容回退。
- Commit: `feat(timezone): render timestamps and review date filters in browser timezone`

### 2. feat(notify): 审核结果 severity/category 统计入库并推送/展示
- `src/db/schema.ts`：`review_records` 新增可空列 `severity_counts`（text）、`category_counts`（text，存 JSON）；`npx drizzle-kit generate` 生成迁移（启动时自动应用）。
- 新建 `src/lib/ocr-stats.ts`：`aggregateComments(comments) → { severity: Record<string,number>, category: Record<string,number> }`（未知值原样计入）。
- `src/lib/worker.ts` 成功（及 skipped 且有 reportPath）时解析 `outputJson.comments` 聚合并写入新列。
- `src/lib/notify.ts` `buildReviewMessage`：成功时追加 `**严重度**: 高 x / 中 y / 低 z` 与 `**类别**: bug n, security n, …`（仅 >0 项）。
- 展示：审核列表「评论数」单元格旁加高/中/低小徽标；`/reviews/[id]` 结果卡片加 severity/category 分布。
- 测试：`src/lib/ocr-stats.test.ts`（聚合正确性、空/缺字段容错）。
- Commit: `feat(notify): include severity/category counts in review push and pages`

### 3. feat(pagination): 列表真分页
- 新建共享分页组件 `src/components/pagination.tsx`（服务端渲染链接：上一页/下一页 + 页码，保留既有 searchParams）+ 页大小选择（client 小组件或链接组，20/50/100）。
- 审核列表：`limit 200` 改为 `limit/offset + count(*)` 双查询；筛选条件并入 URL；排队位置逻辑保留（队列小，代价低）。
- 用户/项目/LLM 配置列表页：同样加分页（按 id 排序）。
- `/api/reviews`：新增 `page`/`pageSize`，返回 `{ records, total, page, pageSize }`（保持旧 limit 参数兼容）。
- 测试：分页参数解析/偏移换算的纯函数单测（如 `parsePagingParams`）。
- Commit: `feat(pagination): server-side paging for lists and reviews API`

### 4. feat(projects): 项目编辑与 webhook 手动配置
- 新建 `src/components/edit-project-button.tsx`（admin）：弹窗含——基本信息（名称只读、仓库地址只读、平台、API 地址、默认分支）、认证（authType + 用户名/密码/SSH 私钥，凭据留空保持不变）、审核（LLM、启用状态）、Webhook 管理。
- Webhook 管理区：展示完整回调地址 `{BASE_URL}/api/webhook/{id}?secret={真实 secret}` + 复制按钮 + 已注册状态；「重注册」「注销」按钮（调既有 POST `/api/projects/[id]/webhook`）；外部 `WebhookRegisterButton` 从项目列表移除。
- PATCH `/api/projects/[id]`：schema 增加 `platform`/`apiBaseUrl`；不接受 `gitUrl`（锁死）。
- GET `/api/projects/[id]/webhook`：`callbackUrl` 返回真实 secret（该端点已 admin-only）。
- Commit: `feat(projects): edit dialog with webhook manual-configuration section`

### 5. feat(users): 管理员随机密码重置
- 新建 `src/lib/password.ts`：`generateRandomPassword(len=12)`（大小写+数字+安全符号，剔除易混字符），单测校验长度/字符集/不含易混字符。
- PATCH `/api/users/[id]`：新增 `resetPassword: true` + `confirmUsername`；仅当 `confirmUsername === target.username`（严格相等）才允许，否则 400；重置时服务端生成密码，响应 `{ ok, password }` 返回明文一次；沿用 `mustChangePassword=true` + `revokeUserSessions`。
- 新建 `src/components/reset-user-password-button.tsx`：展示目标用户名 → 输入框实时比对（完全一致才启用提交）→ 成功后弹窗展示新密码 + 复制；自身行按钮禁用。
- Commit: `feat(users): admin random password reset with username confirmation`

## 自测与验证（每个子功能内 + 最终整体）

1. 每个子功能完成后：`npm run lint`、`npx tsc --noEmit`、`npx vitest run <相关测试文件>`，通过后立即提交该子功能的 commit。
2. 最终整体自测（dev server `node server.js` 手动走查）：
   - 时区：改系统时区/浏览器时区后列表时间随之变化；日期筛选跨时区边界（如 UTC+8 选当天，检查请求参数为前一日 16:00Z 起）。
   - 推送：触发一次审核（或用既有成功记录重试），确认钉钉/飞书消息含严重度/类别行（可先本地 mock webhook 验证）。
   - 分页：种子数据 >20 条时翻页、改页大小、筛选条件保持；`/api/reviews?page=2&pageSize=20` 返回 total。
   - 项目编辑：编辑各字段生效；名称/地址不可改；webhook 回调地址含真实 secret 且可复制；重注册成功。
   - 密码重置：用户名不一致时提交禁用/服务端 400；一致时返回 12 位新密码、旧会话失效、登录后强制改密。
3. `npm run build` 确认生产构建通过。
4. 不做全量回归（用户规则 5）；不推送代码。

## 风险与备注

- 认证方式可在编辑中变更而仓库地址锁定，可能出现「地址格式与新认证方式不匹配」的极端组合（创建时才校验格式）——接受该风险，fetch 失败会有明确报错。
- 新列对历史行为 NULL：推送与页面需容错（NULL → 不显示统计行/徽标）。
- webhook 回调地址含真实 secret，仅 admin 可见（端点与弹窗均已限 admin）。
- `/reviews/[id]` 与列表页的改动依赖任务 2 与任务 3 都会触碰 `reviews/page.tsx`，按任务顺序实施避免冲突。
