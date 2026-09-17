# 原生审核报告详情页：替换 OCR Viewer 反代并移除展示层依赖

## 目标

在 `/reviews/[id]` 页面内直接渲染 OCR 风格的审核报告（站点自有风格），替换 `/ocr-viewer/*` 反代转发方式，并彻底移除对 OCR Viewer 进程的依赖。审核执行仍由 `ocr review` CLI 完成。

## 已确认决策

| 决策点 | 结论 |
|---|---|
| 移除范围 | 仅 Viewer 展示层（进程自动拉起、3 个反代路由、端口设置）；`ocr review` CLI 保留 |
| 数据源 | 仅 `data/reviews/<id>.json`（`review_records.report_path`）+ DB；不读 `~/.opencodereview` 会话 JSONL（放弃 Conversations/Session Tasks/逐文件 Token 明细） |
| 页面结构 | 单页无 Tabs：左侧「结果」卡并入「基本信息」卡（排版优化、重试按钮集成、移除「原始 OCR 输出」块），报告区块追加在合并卡之后 |
| IM 推送链接 | `reportUrlPath()` 改为返回 `/reviews/<id>`（notify.ts:17） |
| 严重度 | 扩展为 4 级：critical→危急 > high→高 > medium→中 > low→低；徽标 critical/high=destructive、medium=default、low=secondary |
| 报告交互 | 严重度/类别客户端筛选 + shiki 服务端语法高亮；不做 Fixed/Ignored 标记 |
| 旧链接兼容 | 彻底删除 `/ocr-viewer/*`、`/r/*`、`/static/*` 路由与 `viewer-proxy.ts`；历史 IM 消息旧链接接受 404 |
| 语法高亮 | 新增 `shiki` 依赖（纯 JS 无 install script），模块级单例 highlighter，github-light/github-dark 双主题 + CSS 变量随 `.dark` class 切换，扩展名→语言映射，未知回退纯文本 |

## 数据可用性（已核实）

报告 JSON（样例 `data/reviews/20.json`、`31.json`）含：`status/llm/message/summary{files_reviewed,comments,total_tokens,input_tokens,output_tokens,cache_read_tokens,elapsed}/tool_calls/comments[]{path,content,suggestion_code?,existing_code?,start_line,end_line,category,severity}/groups/session_id/manifest{input,execution,coverage{selected,completed,reused,failed,waived}}`。渲染所需信息全部可得；仅有会话日志类信息（对话、逐文件 token）不可得且已明确放弃。

## 实施步骤

### 1. feat(reviews): 严重度扩展为 4 级
- `src/lib/ocr-stats.ts`：`SEVERITY_ORDER = ["critical","high","medium","low"]`；`SEVERITY_LABEL` 加 `critical: "危急"`；`formatSeverityCounts` 按新序输出
- `src/components/review-stats.tsx`：`severityVariant` → critical/high=destructive、medium=default、low=secondary
- 更新 `src/lib/ocr-stats.test.ts` 两处断言（unknown critical 用例改为有序计数；formatSeverityCounts critical 用例）

### 2. feat(reviews): 原生报告渲染
- 新增 `src/lib/report-detail.ts`：防御性解析报告 JSON（缺字段容忍）→ `{ meta, coverage, tokens, comments, files }`；评论按 path 分组（组内按 start_line 升序，组按 path 名排序）；severity/category 计数从 comments 计算，comments 缺失时回退 DB `severityCounts/categoryCounts`；文件清单取 `manifest.coverage.selected[].path`，回退去重 comments path。配套 vitest 用例（仅此核心解析逻辑）
- 新增 `src/components/shiki-code.tsx`：模块级单例 highlighter（常用语言集：python/js/ts/jsx/json/ini/go/java/rust/sql/yaml/shell/markdown/css/html 等），`highlight(code, path)` 服务端函数；双主题 `github-light`/`github-dark`，行号列；映射不到的扩展名回退 `text`；glyphs: `--shiki-light`/`--shiki-dark` CSS 变量模式，`globals.css` 增加两行变量适配 `.dark`
- 重构 `src/app/(app)/reviews/[id]/page.tsx`：
  - 合并「基本信息 + 结果」为单卡：项目/触发/分支/范围/提交人/评论数/Session/重试来源/时间线（queuedAt/startedAt/finishedAt）+ 失败原因/跳过原因 + RetryButton（failed/skipped 时）；移除 `RawOutput`、`reportUrl` 链接、`outputSummary` 块；无报告区块时（failed/skipped/queued/running）保留 `StatsSummary`，有报告时移除
  - 追加「审核报告」区块（仅 status=success 且 report JSON 可解析时渲染）：概览行（model/duration/files_reviewed/tool_calls.total/message）、覆盖率（selected/completed/reused/failed/waived）、Token 用量（input/output/cache_read/total）、评论列表（severity+category+行号徽标、content、Existing Code、Suggested Change——shiki 高亮）、文件清单
  - 评论筛选为客户端组件 `src/components/report-comments.tsx`（接收分组+计数 props，纯 state 筛选）
- 列表页 `reviews/page.tsx` 不改（SeverityBadges 随 ocr-stats 自动获得 4 级）

### 3. refactor(viewer): 移除 Viewer 依赖
- 删除 `src/lib/viewer-proxy.ts`、`src/lib/ocr-viewer.ts`、`src/app/ocr-viewer/`、`src/app/r/`、`src/app/static/` 三个路由目录
- `src/instrumentation.ts`：移除 `startViewerIfPossible` 调用
- `src/lib/settings.ts`：移除 `SETTING_KEYS.ocrViewerPort`（DB 旧行残留无害，不迁移）
- `src/app/api/settings/route.ts`：移除 `ocrViewerPort` 字段校验/读取/写入及 probe action
- `src/app/(app)/settings/page.tsx` + `src/components/settings-form.tsx`：移除端口输入与「探测 OCR viewer」按钮
- `src/lib/notify.ts`：`reportUrlPath()` 成功分支直接返回 `/reviews/${record.id}`；`pathToRepoDir` 若仅剩 worker 会话兜底使用则保留（worker.ts:390 仍在用）

### 4. test(e2e): 更新自测脚本
- `scripts/e2e-gitea.mjs` 场景 5：改为校验 `${SITE_URL}/reviews/<id>` 登录可访问（200）+ 未登录被拦（307）；删除 repoDir 推导注释
- L290 通知链接断言：`body.includes("/reviews/")`

### 5. docs: 同步文档
- `README.md`：功能「报告展示」改为「站内原生报告页」；快速开始前置要求去掉 viewer 自动拉起描述（保留 `ocr` CLI 与 LLM 配置要求）；项目结构删除 ocr-viewer 反代行；踩坑记录删除「OCR Viewer Host 校验」「`ocr viewer --addr`」两条，新增「shiki 服务端高亮与双主题」一条
- `docs/p0-findings.md`：第 3 节标注为历史（viewer 已移除），保留 `ocr review` 相关结论（第 5、6 节仍有效）

## 提交拆分（Conventional Commits，逐项完成后提交，不推送）

1. `feat(reviews): extend severity scale to critical/high/medium/low`
2. `feat(reviews): render native ocr-style report on review detail page`
3. `refactor(viewer): remove viewer proxy, auto-start and port setting`
4. `test(e2e): expect in-site report links on /reviews`
5. `docs: native report page and viewer removal`

## 风险与边界

- 旧版报告 JSON 字段缺失（skipped/早期记录）→ `report-detail.ts` 全程防御性解析，解析失败则不渲染报告区块、卡内显示「报告数据不可用」
- `report_path` 指向文件可能被清理 → 同上回退
- shiki 为新增依赖：纯 JS、无 install script，不触发 npm allowScripts 审批
- 报告区块为服务端渲染，shiki 每请求计算量小（单页评论数有限）；highlighter 单例避免重复加载语法

## 自测（完成标准）

1. `npm run lint`、`npx tsc --noEmit`、`npm test`（vitest：ocr-stats 更新用例 + report-detail 新用例）、`npm run build` 全绿
2. `npm run dev` 手测：成功记录详情页（概览/覆盖率/Token/评论分组/筛选/明暗主题下代码高亮/行号）；failed 与 skipped 记录（原因展示 + 重试按钮可用、无报告区块）；列表页 4 级徽标
3. IM 推送消息链接为 `/reviews/<id>`（可用测试渠道或检查 buildReviewMessage 输出）
4. `node scripts/e2e-gitea.mjs`（若 Gitea 测试环境可用；不可用则标注 best-effort 并手测覆盖对应断言）
