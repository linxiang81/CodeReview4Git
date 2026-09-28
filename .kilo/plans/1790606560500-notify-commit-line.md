# 推送消息：移除「作者」行，新增「提交」行

## 目标

钉钉/飞书审核结果推送消息（`buildReviewMessage`，src/lib/notify.ts:25）：

1. **移除** `**作者**` 行（现为 webhook 推送人，手动审核时为 `-`）。
2. **新增单行**（原「作者」位置，`**范围**` 之后、`**状态**` 之前）：

```
**提交**: <人> - <提交信息首行>
```

- `<人>` = 最近一次提交的**提交者**（不取推送人）：有提交人时显示提交人，没有时该部分为空
- `<提交信息首行>` = 审核范围内最新提交（tip）的提交信息**第一个非空行**，超长截断至 200 字符加 `…`；拿不到时该部分为空

示例（钉钉 markdown，飞书 text 自动去掉 `**`）：

```
**项目**: apptest/test-repo
**分支**: master
**范围**: abc1234 → def5678
**提交**: 张三 - fix: 修复登录超时
**状态**: ✅ 完成
```

## 数据来源与优先级

### 人（提交者）
- tip 提交（`commitSha`，无则 `toRef`；manual_branch 需先 `resolveLocalRef` 解析）的 git 提交者 `%cn`，为空则作者 `%an`。

### 提交信息
- tip 提交的 `%B` 原始提交信息，取第一个非空行（trim），截断 ≤200 字符。

### 渲染规则（纯函数便于单测）
`**提交**: ${[latestCommitterName, latestCommitMessage].filter(Boolean).join(" - ") || "-"}`

- 提交者 + 信息：`张三 - fix: 修复登录超时`
- 无提交者：`fix: 修复登录超时`（人为空，不留占位）
- 均无：`**提交**: -`

## 变更文件（按序）

1. **src/db/schema.ts**：`reviewRecords` 新增 2 个可空列
   - `latestCommitterName` text("latest_committer_name")
   - `latestCommitMessage` text("latest_commit_message")
2. **drizzle/**：执行 `npx drizzle-kit generate` 生成迁移（应仅为 2 条 `ALTER TABLE review_records ADD COLUMN`），启动时由 `src/instrumentation.ts → runMigrations()` 自动应用。不回填旧数据。
3. **src/lib/commit-info.ts**（新建，纯函数，无 DB/git 依赖）
   - `firstNonEmptyLine(raw: string, cap = 200): string`（处理 `\r\n`、前导空行、纯空白返回 ""、超长截断加 `…`）
   - `parseGitShowOutput(out: string): { message: string; committerName: string | null } | null`（解析 `%B\x1f%an\x1f%ae\x1f%cn\x1f%ce` 输出）
   - `commitLine(committerName: string | null, message: string | null): string`（上述渲染规则）
4. **src/lib/worker.ts** `runReview`：在 submodule 检查之后、LLM 配置检查**之前**插入采集（best-effort，任何失败仅留 null，不影响审核流程）：
   - 解析 tip（manual_branch 用 `resolveLocalRef`；解析失败则跳过采集，后续原有逻辑自行 markFailed）
   - `runGit(["-C", localPath, "show", "-s", "--pretty=format:%B%x1f%an%x1f%ae%x1f%cn%x1f%ce", tip])` → 存 `latestCommitMessage`、`latestCommitterName`
   - 有任一结果则 `db.update(reviewRecords).set({...})`（try/catch）
5. **src/lib/notify.ts** `buildReviewMessage`：删除第 41 行 `**作者**` 行；同一位置插入
   ```ts
   lines.push(`**提交**: ${commitLine(record.latestCommitterName, record.latestCommitMessage)}`)
   ```
6. **src/lib/commit-info.test.ts**（新建，vitest，仿照 ocr-stats.test.ts 风格）：多行信息/前导空行/CRLF/超长截断/%cn 空回退 %an/commitLine 渲染（有人有信息、无人、均无）/解析容错。

## 不改动

- `mainAuthorName`/`mainAuthorEmail` 列及 webhook、retry 写入（Web UI 列表/详情/搜索仍使用，仅推送消息不再展示）。
- 消息其余行、标题、钉钉/飞书发送逻辑、e2e 断言（scripts/e2e-gitea.mjs 仅断言含 `/reviews/` 链接，不受影响）。

## 边界与失败模式

- 早期失败（仓库缺失、fetch 失败、LLM 配置失败）：采集在 LLM 检查前完成，tip 信息尽量可得；完全拿不到时该行显示 `**提交**: -`（人为空）。
- 旧记录 / 迁移前记录：2 列为 null → 该行显示 `**提交**: -`。可接受，不回填。
- 截断保证钉钉 markdown 消息体不会因超长单行提交信息撑爆。

## 验证

1. `npx drizzle-kit generate` → 确认迁移 SQL 仅新增 2 列；`npm run dev` 启动后迁移自动应用。
2. `npm run test`（vitest 全量，含新增 commit-info 测试）。
3. `npm run lint` + `npx tsc --noEmit`。
4. 全链路真实验证（按 docs/test-environments.md 与 ./.env 真实值，不设 mock；前提：宿主机 `~/.opencodereview/config.json` 已存在；产物一律放 `.test_assets/`；仅无头浏览器）：
   - 向测试 Gitea 项目推送一条**多行长提交信息**（首行有意义、正文很长）→ 触发审核 → 钉钉消息：无「作者」行；`**提交**: <提交者> - <首行>` 且仅一行（提交者 = tip 提交的 git committer）。
   - 手动单 commit 审核 → 同样显示提交者与首行。
   - 「无提交者/均无」渲染由 commit-info 单元测试覆盖（真实链路中 git 提交者几乎必存在，不易自然触发）。
