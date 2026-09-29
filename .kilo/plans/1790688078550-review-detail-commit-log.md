# 审核详情页新增「提交记录」组（范围最近提交，倒序 + 省略行）

## 目标

审核记录详情页（src/app/(app)/reviews/[id]/page.tsx）在「基本信息」与「审核报告」两张 Card 之间新增一张「提交记录」Card，倒序（最新在前）列出**本次审核范围内**的提交信息，每条显示 **短 commit id（SHA 前 7 字符）+ 提交信息第一非空行**（trim，超 200 字符截断加 `…`，复用 `firstNonEmptyLine`）；两列按基线对齐、固定 SHA 列宽（`w-16`）使消息列跨行对齐：

- 范围内提交总数 ≤ 5：全部列出，无省略行。
- 总数 > 5：最新 4 条 → 省略行（`⋯ 已省略 N 次提交记录 ⋯`，N = 总数 − 5，**左对齐**）→ 最早 1 条（最后一行）。

Card 标题带总数：`提交记录 (N)`（与本页 `评论 (N)`/`文件清单 (N)` 风格一致）。

## 已确认决策（用户答复）

1. **数据来源：仅新记录快照**。worker 审核时把提交列表快照存入新列 `commits_json`；功能上线前的旧记录无快照则**整组不渲染**，不做实时计算兜底、不回填。
2. **每行显示短 commit id + 信息首行**：SHA 前 7 字符 + 提交信息第一非空行（不含作者/时间）。<br>（`<span class="text-muted-foreground">后续追加</span>` 用户明确要求每行左侧带短 commit id 以区分提交，故快照需存 SHA；本条取代最初「不含 SHA」的决定。）

## 范围语义（「本次审核范围」= OCR 实际审核范围）

镜像 src/lib/worker.ts runReview 中 OCR args 的分支顺序（`--commit` / `--from --to`）：

- `triggerType === "manual_commit"` 且有 `commitSha` → 单提交（total = 1，忽略 fromCommit）。
- 否则 `fromRef && toRef`（push 为 before/after SHA；manual_branch/retry 为分支名，需 resolveRef）→ `from..to` 范围。
- 否则 `commitSha`（如 retry 自 manual_commit）→ 单提交。
- 都无 → 不采集（组隐藏）。

## 变更文件（按序）

1. **src/db/schema.ts**：`reviewRecords` 新增可空列 `commitsJson: text("commits_json")`。
2. **drizzle/**：执行 `npx drizzle-kit generate`，生成迁移（应仅 1 条 `ALTER TABLE review_records ADD commits_json text;`），`drizzle/` 文件随代码提交部署，启动时 `runMigrations()` 自动应用（项目既定约束）。
3. **src/lib/commit-log.ts**（新建，纯函数，无 DB/git 依赖，便于单测）：
   - `type CommitEntry = { sha: string; message: string }`（message 为提交信息第一非空行；sha 存完整 SHA，渲染时取前 7 字符）。
   - `type CommitLogSnapshot = { total: number; newest: CommitEntry[]; oldest: CommitEntry | null }`（`newest` ≤5 项 / `oldest` 1 项）。
   - `parseCommitLogSnapshot(raw: string | null | undefined): CommitLogSnapshot | null`：防御性解析入库 JSON（仿 `parseCountsJson`：null/空/解析失败/缺字段/条目非法/total≤0 → null）。
   - `parseCommitLogEntries(raw: string): CommitEntry[]`：解析 `git log/show --pretty=format:%H%x1e%B%x1f` 输出——按 `\x1f` 分记录，每条目按首个 `\x1e` 分 sha/信息，信息经 `firstNonEmptyLine`（提交信息含 `\x1e` 属病态，容忍）。
   - `commitDisplayParts(snap: CommitLogSnapshot): { head: CommitEntry[]; omitted: number; tail: CommitEntry | null } | null`（null → 页面隐藏整组）：
     - total ≤ 5 → `head = newest.slice(0, 5)`、`omitted = 0`、`tail = null`；
     - total > 5 → `head = newest.slice(0, 4)`、`omitted = total − 5`、`tail = oldest`；`oldest` 缺失时防御回退为列最新项。
4. **src/lib/git-scope.ts** 新增：
   - `type CommitLogScope = { kind: "commit"; sha: string } | { kind: "range"; from: string; to: string }`。
   - `reviewScopeFromRecord({ triggerType, fromRef, toRef, commitSha }): CommitLogScope | null`（纯函数，按上文「范围语义」镜像 OCR args 分支）。
   - `collectScopeCommitLog(localPath, scope): Promise<CommitLogSnapshot | null>`（best-effort，内部 try/catch 不抛错，**全有或全无**，任一步失败返回 null）：
     - commit 型：`git -C <p> show -s --pretty=format:%H%x1e%B <sha>`（code≠0 或无条目 → null）→ `parseCommitLogEntries` 取首项 → `{ total: 1, newest: [entry], oldest: null }`。
     - range 型：`resolveRef` 解析两端（任一失败 → null）→ `git rev-list --count f..t` 得 total（code≠0 或 0 → null）→ `git log -n 5 --pretty=format:%H%x1e%B%x1f f..t` → `parseCommitLogEntries` 得 newest → 仅当 total > 5：`git rev-list --reverse f..t` 取**首行**（= 最早提交 sha）再 `git show -s --pretty=format:%H%x1e%B <sha>` 得 oldest。
     - 注意（已实测）：`git log/rev-list --reverse -n 1` 的 `-n` 先于 reverse 生效，返回的是**最新**提交；取最早必须用 `--reverse` 全量枚举取首行。
5. **src/lib/worker.ts** `runReview`：在空范围跳过检查之后、现有 commitCount 采集 try/catch 块之后，紧邻新增独立 best-effort 采集块（不动 countScopeCommits 既有语义）：
   ```ts
   // 采集范围内提交列表快照（best-effort：失败留空，不影响审核流程）
   try {
     const scope = reviewScopeFromRecord(record)
     const snap = scope ? await collectScopeCommitLog(project.localPath, scope) : null
     if (snap) {
       db.update(reviewRecords).set({ commitsJson: JSON.stringify(snap) })
         .where(eq(reviewRecords.id, recordId)).run()
     }
   } catch { /* 忽略 */ }
   ```
   位于 push ref 校验 / submodule 跳过 / tip 采集 / LLM 检查之前 → 后续任一步失败的记录也尽量带提交列表。同项目操作已被 `withRepoLock` 串行，无并发冲突。
6. **src/app/(app)/reviews/[id]/page.tsx**：解析并渲染（放在「基本信息」Card 之后、「审核报告」Card 之前）：
   ```tsx
   const commitSnap = parseCommitLogSnapshot(record.commitsJson)
   const commitParts = commitSnap ? commitDisplayParts(commitSnap) : null
   ...
   {commitParts && commitSnap && (
     <Card>
       <CardHeader><CardTitle className="text-base">提交记录 ({commitSnap.total})</CardTitle></CardHeader>
       <CardContent className="space-y-1">
         {commitParts.head.map((e, i) => <CommitRow key={`${e.sha || i}`} entry={e} />)}
         {commitParts.omitted > 0 && (
           <p className="text-left text-xs text-muted-foreground">⋯ 已省略 {commitParts.omitted} 次提交记录 ⋯</p>
         )}
         {commitParts.tail != null && <CommitRow entry={commitParts.tail} />}
       </CardContent>
     </Card>
   )}
   ```
   行组件（SHA 左列固定宽 + 消息右列，基线对齐；空信息渲染 `-`）：
   ```tsx
   function CommitRow({ entry }: { entry: CommitEntry }) {
     return (
       <p className="flex items-baseline gap-2 text-sm">
         <span className="w-16 shrink-0 font-mono text-muted-foreground">{entry.sha.slice(0, 7)}</span>
         <span className="min-w-0 break-words">
           {entry.message || <span className="text-muted-foreground">-</span>}
         </span>
       </p>
     )
   }
   ```
   API `GET /api/reviews/[id]` 返回整行 record，新列自动带出，无需改动。
7. **测试**（vitest，仿 commit-info.test.ts 风格）：
   - **src/lib/commit-log.test.ts**（新建）：`parseCommitLogSnapshot`（null/空/非法 JSON/缺字段/条目非法/total≤0/合法/空信息条目保留）、`parseCommitLogEntries`（单条与多条 %H%x1e%B%x1f/记录分隔/空信息条目/缺字段分隔丢弃/多行 %B 取首非空行/含 \x1e 病态/超长截断）、`commitDisplayParts`（total=1/3/5 → 全列无省略；total=6 → head 4 + omitted 1 + tail；total=30 → omitted 25；newest 超长防御裁剪；total>5 且 oldest 为 null 的防御路径；空信息 oldest 保留为 tail）。
   - **src/lib/git-scope.test.ts**（新建，仅纯函数）：`reviewScopeFromRecord`（push/retry-push → range；manual_branch → range；manual_commit 含/不含 fromCommit → commit；retry 自 manual_commit → commit；无任何 ref → null；有 from/to 时优先 range）。

## 不改动

- `countScopeCommits` 与列表页「提交数」语义（manual_commit+fromCommit 的记录「提交数」按 from..to 计数，与本组 total 可能不一致——既有行为，不在本需求内）。
- 列表页、推送消息（buildReviewMessage）、报告 API、`firstNonEmptyLine` 既有签名。
- 不做旧记录实时兜底与回填（用户已确认）。

## 边界与失败模式

- 旧记录 / queued / running（worker 尚未跑到采集）→ `commits_json` 为 null → 整组隐藏。
- 新分支首推（before 为全 0 SHA，直接建 skipped，worker 不处理）、空范围（from==to 提前 skipped）→ 无快照 → 隐藏。
- fetch 失败 / 分支名解析失败 / LLM 配置失败 → 采集点已过，能拿到多少算多少（best-effort）；完全失败 → 隐藏，不影响审核流程与既有失败分类。
- 超大范围：`rev-list --reverse` 全量枚举仅逐行 SHA（41B/行），`%B` 仅对 -n 5 与最早 1 条格式化，内存与耗时可控。
- 快照与 `commitCount` 各自独立采集，个别记录可能一方为 null——互不阻塞。

## 验证

1. `npx drizzle-kit generate` → 确认迁移仅新增 1 列；`npm run dev` 启动后迁移自动应用。
2. `npm run test`（vitest 全量：现有 155 项 + 新增 commit-log / git-scope 测试）。
3. `npm run lint` + `npx tsc --noEmit`。
4. 真实链路验证（按 docs/test-environments.md 与 ./.env 真实值，不设 mock；宿主机 `~/.opencodereview/config.json` 已存在；仅无头浏览器；产物放 `.test_assets/`）。已执行：
   - 范围 `1d8a8d3..4d0fb60`（7 提交，GitLab apptest）→ 记录 #17（success）：`提交记录 (7)` 显示 4 条最新 + `⋯ 已省略 2 次提交记录 ⋯`（左对齐）+ 最早 1 条，每行 `短SHA + 信息首行`。截图 `.test_assets/reviews-commitlog-7commits-v2.png`。
   - 范围 `1d8a8d3..cb632a7`（5 提交）→ 记录 #18（success）：`提交记录 (5)` 全部倒序列出、无省略行。截图 `.test_assets/reviews-commitlog-5commits-v3.png`。
   - 单 commit `73d2a09`（Gitea cr4g-test）→ 记录 #16（success）：`提交记录 (1)` 仅 1 行。截图 `.test_assets/reviews-commitlog-single-v2.png`。
   - 旧记录 #13/#15（快照 null / 旧格式）→ 详情页无「提交记录」组（预期行为）。截图 `.test_assets/reviews-commitlog-old-record.png`。
   - 注：格式从「仅信息行」升级为「SHA+信息」后，旧格式快照会被解析拒绝而隐藏（功能未发布，仅测试记录受影响，重新审核即生成新格式）。
