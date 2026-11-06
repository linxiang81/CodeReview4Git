# 独立通知配置页面 + 通知配置多选引用 + LLM 测试超时加倍

## 目标

把「钉钉/飞书通知详情」从项目/系统配置中抽出，成为可复用的命名实体「通知配置」，像 LLM 配置一样：

- 新增独立页面 `/notification-configs`：增删改查通知配置（名称 + 平台 + webhook + 加签密钥），带「测试推送」按钮。
- 项目配置、系统设置中不再填 webhook 地址，只**选择**引用哪些通知配置；**一个都不选 = 不通知**。
- 顺带把 LLM 连接测试超时从 20s 加倍到 40s。

## 已确认的设计决策

| 决策点 | 结论 |
| --- | --- |
| 使用处选择方式 | **多选**（复选框列表）。一个项目/系统位可同时勾选多条通知配置（如钉钉一条 + 飞书一条）；全不勾 = 不通知 |
| 单条通知配置的粒度 | **单一平台**：一条 = 钉钉 **或** 飞书 |
| 旧数据 | **不迁移，手工重配**；旧 `notify_channels` 表与 4 个 `system_settings` 通知 key **全部物理删除**（含现有 webhook 地址与明文加签密钥） |
| 系统级用途 | **周报与告警分别选**（各自多选、各自可不选=不推送） |
| Webhook URL 存储 | **加密存储、不回显**：新增 `webhook_url_enc`；URL 与加签密钥都走 `encryptSecret`。列表页显示脱敏地址（host + 尾 6 位） |
| 保存时是否强制测试 | **不强制**：只提供「测试推送」按钮，保存无条件生效 |
| 停用语义 | 有 `enabled` 字段。停用后：选择列表**不再列出**它，但**已绑定的仍显示**（不静默清空）；发送时跳过并记日志 |
| 项目弹窗 | 原第 3 步「通知渠道」并入第 2 步「审核与 Webhook」，弹窗 3 步 → 2 步 |
| LLM 超时加倍 | `src/lib/llm-test.ts:23` 的 `AbortSignal.timeout(20000)` → `40000`（仅连接测试；`ocr-config.ts` 的 `timeout_sec: 600` 是审核兜底，**不动**） |

## 数据模型

### 新表 `notification_configs`

```
id                INTEGER PK AUTOINCREMENT
name              TEXT NOT NULL              -- 显示名，如「研发群-钉钉」
platform          TEXT NOT NULL              -- enum: dingtalk | feishu
webhook_url_enc   TEXT NOT NULL              -- 加密后的 webhook 地址
secret_enc        TEXT                       -- 加密后的加签密钥（可选）
enabled           INTEGER NOT NULL DEFAULT 1
created_at        TEXT NOT NULL
```

平台用 CHECK 约束还是应用层 enum？——跟随 `llm_configs` 的做法：`text("platform", { enum: [...] })`（应用层约束，drizzle 生成 `text` 列，不加 CHECK）。`llm_configs.enabled` 就是这么做的，保持一致。

### 新表 `project_notify_configs`（项目 ↔ 通知配置 多对多）

```
project_id    INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE
config_id     INTEGER NOT NULL REFERENCES notification_configs(id) ON DELETE CASCADE
PRIMARY KEY (project_id, config_id)
```

### 新表 `system_notify_configs`（系统位 ↔ 通知配置 多对多，带用途区分）

```
scope         TEXT NOT NULL                  -- enum: report | alert
config_id     INTEGER NOT NULL REFERENCES notification_configs(id) ON DELETE CASCADE
PRIMARY KEY (scope, config_id)
```

`scope` 两个取值：
- `report` → 周报（定时 cron + 页面手动推送，共用一组）
- `alert` → LLM 失效告警

「系统位用多选且要区分用途」与「项目位是多对多」形态不同，用两张表比一张表加 nullable scope 列更清晰（scope 在系统表里是 NOT NULL 的一部分，PRIMARY KEY (scope, config_id) 天然去重）。

### 删除

- `DROP TABLE notify_channels`
- 删除 `system_settings` 中 4 个 key：`system_dingtalk_webhook_url` / `system_dingtalk_secret` / `system_feishu_webhook_url` / `system_feishu_secret`

## 实施步骤

### 1. Schema + 迁移

**`src/db/schema.ts`**
- 新增 `notificationConfigs`、`projectNotifyConfigs`、`systemNotifyConfigs` 三张表（导出）
- 删除 `notifyChannels` 表定义

**迁移**
- 按项目约定（AGENTS.md「schema_change_requires_drizzle_generate」）：改完 schema 必须跑 `npx drizzle-kit generate` 生成 SQL，并把 `drizzle/` 目录随代码提交
- 生成的 SQL 需包含：3 张 `CREATE TABLE` + `DROP TABLE notify_channels`
- 删除 4 个 `system_settings` key 是数据操作、不是 schema 变更 → 写成迁移 SQL 里的 `DELETE FROM system_settings WHERE key IN (...)`（`system_settings` 表本身不变，无需 drizzle 感知）
- 注意：drizzle-kit 对 SQLite 的 `DELETE` 语句生成器不熟；最稳做法是 `npx drizzle-kit generate --custom` 生成空迁移后手写 SQL。**验证**：迁移后 `drizzle/meta/_journal.json` 的 `when` 时间戳必须大于上一个条目，否则 migrator 会跳过（见 `node_modules/drizzle-orm/sqlite-core/dialect.js:660` 的 `Number(lastDbMigration[2]) < migration.folderMillis` 判断）

**`src/lib/settings.ts`**
- 删除 `SETTING_KEYS` 里的 4 个系统通知 key

### 2. 数据访问层 `src/lib/notification-configs.ts`（新增）

集中放读写与解密逻辑，避免 API route / notify / 页面各写一份：

```ts
export type NotifyConfigRow = typeof notificationConfigs.$inferSelect

/** 读取并解密；解密失败返回 null（不抛出） */
export function resolveNotifyConfig(id: number): {
  id: number; name: string; platform: "dingtalk" | "feishu";
  webhookUrl: string; secret: string | null;
} | null

/** 项目绑定的通知配置（仅 enabled 的才用于发送；停用的仍返回以便 UI 显示） */
export function listProjectNotifyConfigs(projectId: number): NotifyConfigRow[]
export function listSystemNotifyConfigs(scope: "report" | "alert"): NotifyConfigRow[]
export function setProjectNotifyConfigs(projectId: number, configIds: number[]): void
export function setSystemNotifyConfigs(scope: "report" | "alert", configIds: number[]): void
```

- 解密用 `src/lib/crypto.ts` 的 `decryptSecret`，包 try/catch（现状 `src/lib/notify.ts:154` 的 `safeDecrypt` 模式）
- `setProjectNotifyConfigs` 用「事务内 delete + insert」实现全量替换
- 发送时按 `enabled` 过滤：停用的配置**跳过并记一行日志**（不抛错）
- 列表页脱敏：`maskTarget()`（现 `src/lib/notify.ts:92`）已能脱敏，但需要 host + 尾 6 位，跨函数复用：把 `maskTarget` 导出，或在 `notification-configs.ts` 里另写一个给 UI 用的版本（UI 只要 host + 尾 6 位，不需要 scheme）

### 3. 发送逻辑 `src/lib/notify.ts`

**`sendReviewNotification(recordId)`**（现 `src/lib/notify.ts:166`）
- 改为：查 `project_notify_configs` → join `notification_configs` → 逐条按 `platform` 调 `sendDingtalk` / `sendFeishu`
- 保留现有的 `buildReviewMessage` / `buildReportUrl` 不变
- 保留「通知失败仅记日志，不影响审核结果」的语义（调用方 `src/lib/worker.ts:165` 已 try/catch）

**`sendSystemNotification(title, markdown, text)`**（现 `src/lib/notify.ts:188`）
- 签名要区分用途。改为两个函数，或加 `scope` 参数。**推荐**：
  ```ts
  export async function sendSystemNotification(
    scope: "report" | "alert", title: string, markdown: string, text: string
  ): Promise<NotifyResult[]>
  ```
- 调用方同步改：
  - `src/lib/reports.ts:130` → `sendSystemNotification("report", ...)`
  - `src/lib/worker.ts:440`（LLM 失效告警）→ `sendSystemNotification("alert", ...)`
- 现状 `sendSystemNotification` 是「一次调用同时发钉钉+飞书」。新语义是「发给 scope 关联的每一条通知配置」，一条通知配置只有一个平台 → 每条配置各发一次，平台由配置决定。

**`sendDingtalk` / `sendFeishu`**（`src/lib/notify.ts:103` / `:127`）—— 签名不变，但加签逻辑要能处理「secret 解密失败」：`secret` 传 `null` 则不加签（现状已如此）。加签失败时钉钉会返回非 0 errcode → 已有的错误处理会捕获。

### 4. API 路由

**`src/app/api/notification-configs/route.ts`（新增）**
- `GET` → 列出全部通知配置（含 `inUse` 标记：被项目或系统任一引用）+ 脱敏后的 webhook 预览
- `POST` → 新建：`{ name, platform, webhookUrl, secret?, enabled }`；**不强制测试**
- 权限：`requireAdmin()`

**`src/app/api/notification-configs/[id]/route.ts`（新增）**
- `PATCH` → 更新。`secret` 留空 = 保持不变（`apiKey` 同款处理）；`webhookUrl` 改了才更新 `webhook_url_enc`
- `DELETE` → 删除前检查是否被 `project_notify_configs` / `system_notify_configs` 引用 → 409「该通知配置正被引用，无法删除」（同 `src/app/api/llm-configs/[id]/route.ts:85` 的做法）
- `POST` → **测试推送**：解密后按平台发一条测试消息，返回 `{ ok, message }`（同 `TestLlmButton` 的交互模式）

**`src/app/api/projects/[id]/notify-channel/route.ts`**
- **删除**（旧语义已废弃）。项目与通知配置的绑定改走项目 PATCH。

**`src/app/api/projects/[id]/route.ts`**
- `patchSchema` 增加 `notifyConfigIds: z.array(z.number().int().positive()).optional()`
- PATCH 里：`notifyConfigIds !== undefined` → 调 `setProjectNotifyConfigs(projectId, ids)`
- DELETE 里：`db.delete(projectNotifyConfigs).where(eq(projectNotifyConfigs.projectId, projectId)).run()`（替换原 `notifyChannels` 删除）
  - 注：`ON DELETE CASCADE` 已能级联，但现有 DELETE 路由是显式逐表删除（`reviewRecords` / `pushEvents` / `notifyChannels`），保持风格一致，显式删

**`src/app/api/settings/route.ts`**
- GET：`settings` 里去掉 4 个 `systemDingtalk*/systemFeishu*`，改为 `systemReportNotifyConfigIds: number[]` 与 `systemAlertNotifyConfigIds: number[]`
- PUT：schema 加 `systemReportNotifyConfigIds` / `systemAlertNotifyConfigIds`（`z.array(z.number().int().positive()).optional()`），去掉 4 个旧字段
- 写入走 `setSystemNotifyConfigs("report"|"alert", ids)`

### 5. 页面

**`src/app/(app)/notification-configs/page.tsx`（新增）**
- 结构完全对照 `src/app/(app)/llm-configs/page.tsx`：admin 守卫（`me.role !== "admin"` → `redirect("/")`）、分页（`parsePagingParams` / `Pagination`）、表格
- 列：ID / 名称 / 平台 / Webhook（脱敏）/ 状态 / 操作
- 「新建通知配置」按钮 → `src/components/notification-configs.tsx` 里的 `CreateNotifyConfigButton`

**`src/components/notification-configs.tsx`（新增）**
- 参照 `src/components/llm-configs.tsx` 的 4 个组件：`CreateNotifyConfigButton` / `EditNotifyConfigButton` / `TestNotifyConfigButton` / `DeleteNotifyConfigButton`
- 表单字段：名称、平台（`dingtalk`/`feishu` 单选按钮组，参照 `project-dialog.tsx:424` 的按钮组样式）、Webhook URL、加签密钥（可选，留空保持不变）、启用开关
- 「测试推送」按钮：调 `POST /api/notification-configs/[id]`，展示 `✓/✗` + message

**`src/app/(app)/projects/page.tsx`**
- 删掉 `notifyChannels` 查询（`channelRows` / `channelMap`）
- 改为查 `project_notify_configs` join `notification_configs`，得到每个项目绑定的通知配置名列表
- 表格加一列「通知」：显示配置名（逗号分隔），无则 `-`
- `ProjectDialog` 的 `notify` prop 从「填地址」改为「已选配置 id 列表」

**`src/components/project-dialog.tsx`**
- `STEPS` 去掉第 3 步 → `["仓库与认证", "审核与 Webhook"]`
- 第 2 步增加「通知配置」多选区（复选框列表，列出 enabled 的通知配置；已绑定但已停用的也要显示，标注「已停用」）
- 删掉第 3 步的 4 个输入框
- `confirm()` 里把 `saveNotify()` 换成把 `notifyConfigIds` 一起 PATCH 给 `/api/projects/[id]`
- 注意：第 2 步现在是最终步，「下一步」按钮改为「确认保存」；第 1 步的「下一步」改为到第 2 步

**`src/app/(app)/settings/page.tsx` + `src/components/settings-form.tsx`**
- 把「系统级通知渠道（周报与告警）」卡片替换为「系统通知配置」卡片，两个多选区：
  - 「周报推送用哪些通知配置」（定时 + 手动）
  - 「LLM 失效告警用哪些通知配置」
- 删掉 4 个 webhook/密钥输入框
- 多选组件需要复用到 3 处（项目弹窗 + 系统设置 2 组）→ 抽成 `src/components/notify-config-multi-select.tsx`（client component，props: `options: {id,name,platform,enabled}[]`, `value: number[]`, `onChange`）

**`src/components/nav.tsx`**
- `NAV_ITEMS` 加一条：`{ href: "/notification-configs", label: "通知配置", icon: Bell, adminOnly: true }`
- icon 从 `lucide-react` 取 `Bell`（该包已装，`lucide-react@^1.46.0`）
- 位置：`/llm-configs` 之后、`/settings` 之前（通知配置在逻辑上属于配置类）
- 注意：`/llm-configs` 与 `/settings` 现在都用 `Settings` 图标；通知配置用 `Bell` 区分

### 6. LLM 超时加倍

**`src/lib/llm-test.ts:23`**：`signal: AbortSignal.timeout(20000)` → `AbortSignal.timeout(40000)`

### 7. 文档

- `README.md:13`「**通知**：项目级钉钉/飞书机器人…」→ 改为「通知配置：可复用的钉钉/飞书机器人配置（加密存储地址与加签密钥，支持测试推送）；项目与系统设置按需多选引用，全不选即不通知」
- `README.md:14`「推送系统级通知」措辞保持
- `docker/README.md:134` 提到 `CRED_MASTER_KEY` 用于加密「通知加签密钥」→ 补充「通知 Webhook 地址」
- `AGENTS.md` 仓库结构里 `src/lib/` 列表加上 `notification-configs.ts`（可选，AGENTS.md 已较详细）

## 关键取舍与风险

### 加密 webhook URL 带来的连带影响

- **URL 不能回显**：编辑弹窗里 Webhook 字段必须留空 = 保持不变（与加签密钥一致）。用户想看当前地址 → 只在列表页看脱敏形式（host + 尾 6 位）
- **列表页需要能区分两条配置**：脱敏后可能撞名 → 列表同时显示「名称 + 平台」，名称唯一性由用户自己保证（不设 unique 约束，与 `llm_configs.name` 一致）
- **测试推送失败时无法自查 URL**：编辑时若用户改了 URL 但没保存，测试按钮会测的是旧 URL。要么先保存再测，要么在编辑弹窗里也提供「按当前输入测试」路径。**建议**：编辑弹窗的测试按钮提示「保存后可测试」，测试按钮放在列表行上（用已保存的配置测）。这样语义清晰、无歧义。

### `enabled` 停用与引用的交互

- 停用后**列表页仍显示**（标「停用」），因为可能已被引用
- 项目/系统的选择列表：停用的不列出新选项，但**已选中的仍显示**并标注「已停用」
- 发送时跳过停用的配置，记 `console.log("[notify] 跳过已停用的通知配置 #id")`
- 这与 `llm_configs` 现状不同（LLM 停用后项目选择器直接不列出，且已选项目会被静默清空——见 `projects/page.tsx:70-88` 的 `llmName` 补齐逻辑）。**通知侧不静默清空**是刻意选择：静默清空会导致用户以为还在推，实际不推

### 删除旧表与旧 key 的不可逆性

- 现有已配置的 webhook 地址与加签密钥会**永久丢失**，需手工重配
- 这是用户明确确认的（「全部物理删除」）
- 但 `system_settings` 里的旧 key 是**明文存密钥**的，删掉同时消除了一个安全隐患（现状 `src/app/api/settings/route.ts:26-27` 把明文 secret 回显给前端）
- 迁移 SQL 里的 `DELETE FROM system_settings WHERE key IN (...)` 会删掉整行（表结构是 key/value 两列，无软删除概念）

### SQLite 迁移执行顺序

- `drizzle/` 的 SQL 由 `src/db/migrate.ts` 的 `migrate(db, { migrationsFolder: "./drizzle" })` 在 `instrumentation.ts` 启动时执行
- SQL 语句以 `--> statement-breakpoint` 分隔（`node_modules/drizzle-orm/migrator.cjs:49`）
- 迁移里 `DROP TABLE notify_channels` 要注意外键：现有 `notify_channels.project_id` 引用 `projects(id)`，drop 该表本身不违反外键（是子表）。但 `projects` 表的删除路径里要一并清 `project_notify_configs`
- `PRAGMA foreign_keys = ON` 已在 `src/db/index.ts:15` 开启 → `DROP TABLE` 时若有外键引用会失败。`notify_channels` 无被引用，安全
- `project_notify_configs` / `system_notify_configs` 的 `ON DELETE CASCADE` 需要 SQLite 实际生效 → drizzle 生成的 DDL 会带 `ON DELETE CASCADE`（已确认 `drizzle-kit` 的 `SQLiteCreateTableConvertor` 支持 `onDelete` 输出，见 `node_modules/drizzle-kit/bin.cjs:23286`）

### 「测试推送」会真的发消息

- 调真实 webhook，会在群里发一条消息。按钮文案需明确（用 `sonner` toast 提示「已发送测试消息」）
- 这是用户明确要的功能

### 前端多选组件

- `@radix-ui/react-checkbox` 已在 `node_modules`（`radix-ui` umbrella 包的依赖，`package-lock.json:2510`），但**未在 `package.json` 的 `dependencies` 里直接声明**
- 两种做法：
  - **A（推荐）**：在 `package.json` 加 `"@radix-ui/react-checkbox": "^1.3.11"` + 跑 `npm install` 更新 lockfile，然后 `src/components/ui/checkbox.tsx` 用它（与 `switch.tsx` / `select.tsx` 的写法一致）
  - **B**：不引新依赖，用原生 `<input type="checkbox">` + Tailwind 样式。零依赖，但样式要自己调
- 考虑到仓库已有 `src/components/ui/*` 全是 radix 包装，选 A 更一致。注意 `package-lock.json` 里 registry 是 `registry.npmmirror.com`，`npm install` 应沿用默认配置

### 与 e2e 脚本的关系

- `scripts/e2e-gitea.mjs` 不涉及通知配置（已确认无 `notify`/`dingtalk`/`feishu` 相关逻辑），无需改动
- **本次不做 gitea/github/gitlab 实测**（用户明确要求：测试环境有问题）。验证改为：
  - 单元测试（vitest）覆盖 `src/lib/notification-configs.ts` 的加解密、绑定替换、停用过滤
  - 无头浏览器验证 UI 流程（新增通知配置 → 项目多选 → 保存 → 触发推送）
  - `npm run lint` + `npx tsc --noEmit` + `npm run build`
  - **不跑** `scripts/e2e-gitea.mjs`

## 验证计划

```bash
# 1. 类型 + lint + 单测
npx tsc --noEmit
npm run lint
npm run test

# 2. 生成迁移（改完 schema 后）
npx drizzle-kit generate
# 检查 drizzle/ 下新文件内容与 _journal.json 的 when 时间戳递增

# 3. 构建
npm run build

# 4. 无头浏览器验证（.test_assets/ 产物，不入库）
#    - /notification-configs：新建两条（钉钉+飞书）→ 列表显示脱敏地址 → 测试推送
#    - /projects：编辑项目 → 第 2 步多选通知配置 → 保存 → 列表「通知」列显示名称
#    - /settings：周报组与告警组各选一条 → 保存 → 检查 system_notify_configs 表
#    - 不选任何配置 → 保存 → 触发审核 → 无推送
#    - 停用一条已绑定的配置 → 触发推送 → 日志显示跳过
```

新增单元测试文件：`src/lib/notification-configs.test.ts`

测试用例（用 `better-sqlite3` 内存库，不依赖真实 `data/app.db`）：
- `resolveNotifyConfig` 正确解密 URL 与 secret；密文损坏时返回 `null` 而不抛错
- `setProjectNotifyConfigs` 全量替换语义：先设 [1,2] 再设 [2]，结果只剩 [2]
- `setSystemNotifyConfigs("report", ...)` 与 `("alert", ...)` 互不影响
- 停用配置在「待发送列表」中被过滤掉
- 空数组 → 无绑定（不通知）

## 实施记录（已完成）

### 实际落地与计划的差异

1. **迁移拆成两个文件生成**：`drizzle-kit generate` 在「同批既有新增表又有删除表」时会弹交互式改名确认（`bin.cjs:32812` 的 `ResolveSelect`），无 TTY 直接失败。解法：拆成两次 generate——第一次只加表（`0006_add_notification_configs.sql`），第二次只删表（`0007_drop_notify_channels.sql`）。只有「纯新增」或「纯删除」时才会走 `bin.cjs:32795` 的无提示分支。
2. **旧 `system_settings` key 的清理写在 `0007` 里**：drizzle 不管数据变更，手写 `DELETE FROM system_settings WHERE key IN (...)` 追加到 `0007_drop_notify_channels.sql`，用 `--> statement-breakpoint` 分隔（migrator 按此切分，见 `node_modules/drizzle-orm/migrator.cjs:49`）。
3. **`notify.ts` 全部函数加了可选 `db` 参数**（默认 `getDb()`）：让发送逻辑可单测（`src/lib/notify.test.ts` 用内存库跑）。顺带把「查配置→解密→发送」从 N+1 查询改成一次 join + 逐行解密（`resolveNotifyConfigRow`）。
4. **多选组件用原生 `<input type="checkbox">` 封装成 `src/components/ui/checkbox.tsx`**：`@radix-ui/react-checkbox` 已作为 `radix-ui` 的传递依赖在 lockfile 里（`package-lock.json:2510`），但不在 `package.json` 的直接依赖里。已显式添加 `"@radix-ui/react-checkbox": "^1.3.11"` 并同步 lockfile（resolved URL 保持 `registry.npmmirror.com` 以与全库一致）。
5. **新增 `src/lib/notify.test.ts`**（计划外）：覆盖项目侧/系统侧发送的平台分派、跨平台扇出、停用过滤、空绑定不发送。

### 验证结果

| 项 | 结果 |
| --- | --- |
| `npx tsc --noEmit` | ✅ 0 error |
| `npm run lint` | ✅ 0 error（7 个 warning 全是改动前就有的） |
| `npx vitest run` | ✅ 13 文件 / 143 用例全绿（新增 27 个） |
| `npm run build` | ✅ 成功，`/notification-configs` 页面与 2 个 API 路由已注册 |
| 新库迁移 | ✅ 3 张新表建成，`notify_channels` 已删，4 个旧 system_settings key 已清空 |
| 浏览器（无头）流程 | ✅ 建配置→列表脱敏显示→编辑不回显→项目多选→保存→列表「通知」列→空选=不通知→停用仍显示并保留绑定→删除被引用报 409→系统两组多选互不干扰 |
| 真实推送（本地 mock webhook） | ✅ 钉钉收到 `msgtype:markdown`、飞书收到 `msg_type:text`；周报组与告警组分派正确；清空后不再发请求 |

**未做**（按用户要求跳过）：gitea/github/gitlab 实测。验证改用本地 mock webhook + 内存库单测 + 无头浏览器完成。

### 遗留注意

- 仓库内 `data/app.db` 已被迁移（旧 `notify_channels` 数据与 4 个明文 system_settings key 已**永久删除**），本地若要用通知功能需在「通知配置」页重新创建配置并重新绑定项目——这正是「不迁移、手工重配」的设计预期。
- 生产容器（37031 上的 Docker 实例）用独立数据卷，未受本次迁移影响；但它跑的是旧镜像，部署新镜像后需按同样步骤重配。

## 不在本次范围

- 不做旧数据自动迁移（用户已确认手工重配）
- 不跑 gitea/github/gitlab 端到端测试（测试环境有问题，用户明确要求）
- 不做通知配置的权限分级（沿用 admin-only，与 LLM 配置一致）
- 不支持自定义 webhook 之外的其他通知渠道（邮件、企微等）
- 不做通知发送记录/历史留痕（现状也没有）
