# 评论区突出显示 + 文件名标识度增强计划

## 目标
审核详情页（`src/app/(app)/reviews/[id]/page.tsx` → `ReportComments`）评论与评论之间区分度不足、文件名标识弱。本计划只改展示层，让使用者扫一眼即可定位重点评论及所属文件。

已确认决策：每条评论独立卡片 + 严重度左侧色条 + 头部编号行。

## 现状（已核实）
- `src/components/report-comments.tsx:50-70`：`CommentItem` 为裸 `li.space-y-2 border-b pb-3`，相邻评论仅靠 1px 下边框分隔，无背景、无卡片边界。
- 头部仅 `SeverityTag/CategoryTag`（`src/components/review-stats.tsx:25-45` 纯文本 `span`，非 Badge）+ `font-mono text-muted-foreground` 行号，视觉权重低。
- 文件分组头 `src/components/report-comments.tsx:176` 为裸 `p.font-mono text-xs font-medium`，无背景、无图标、无计数徽标，长路径下淹没在评论流中。
- `severity` 取值见 `src/lib/ocr-stats.ts:3`：`critical/high/medium/low` + 未知小写键；`category` 见 `CATEGORY_ORDER`。解析/筛选逻辑（`report-detail.ts`、`ReportComments` state）不在本次改动范围。

## 范围
- 仅改 `src/components/report-comments.tsx`（`CommentItem`、分组头、编号透传）+ 按需小改 `src/components/review-stats.tsx` 的 `SeverityTag/CategoryTag` 为 Badge 形态（或在 `report-comments.tsx` 内本地封装，避免影响列表页）。
- 不改：`report-detail.ts` 解析、`page.tsx` 数据流、筛选逻辑、shiki 高亮、`globals.css` 主题变量（除非需要补 2-3 个色条色值，可用 Tailwind 现成色）。

## 设计

### 1. CommentItem 卡片化（核心）
- `li` 改为独立卡片：`rounded-lg border bg-card shadow-xs overflow-hidden`，组内 `ul.space-y-3` 保持，移除 `border-b/last:border-b-0` 模式。
- 左侧严重度色条：卡片用 `border-l-4`，颜色映射（浅/深色均可读）：
  - `critical` → `border-l-destructive`（+ 头部 Severity 用 `destructive` Badge 变体加粗）
  - `high` → `border-l-orange-500`
  - `medium` → `border-l-amber-400`（dark 下 `dark:border-l-amber-300` 保证对比）
  - `low` → `border-l-sky-500`
  - 缺失/未知 → `border-l-border`
- 卡片内 `p-3`，结构：
  1. 头部行：`#N`（全局连续编号，`tabular-nums font-semibold`，锚点 `id=comment-N`）+ `SeverityTag` + `CategoryTag` + 行号 `font-mono text-xs`（保留 `path:start-end` 格式）。
  2. 正文 `text-sm whitespace-pre-wrap`。
  3. `Existing Code / Suggested Change` 代码块保持现有 `CodeHtml`，仅加 `mt-2` 间距。
- `SeverityTag/CategoryTag` 在评论卡片内升级为 Badge 形态（`outline` 变体打底，critical 用 `destructive`），图标保留（与推送一致）。

### 2. 文件名分组头标识度
- 分组头由裸 `p` 改为条带：`flex items-center gap-2 rounded-md bg-muted px-2.5 py-1.5 border`。
- 内容：文件图标（`📄` 或 lucide `FileCode2`，与现有 emoji 图标体系一致则用 emoji 零依赖）+ 路径 `font-mono text-xs font-semibold truncate`（`title` 放全路径），+ 右侧计数徽标 `Badge variant=secondary` 显示 `N 条`。
- 可选增强（实现时二选一，默认前者）：路径拆分渲染 `dirname`（muted）+ `basename`（foreground 加粗），长路径只截中间，保留文件名可读。
- 分组头与卡片拉开间距：外层 `space-y-4` 保持，组内 `space-y-2 → space-y-3`，卡片 `ul.pl-3` 保留或改为 `pl-1 sm:pl-3` 避免窄屏挤压。

### 3. 编号规则（前次提问被跳过，此处定为默认）
- 全局连续编号 `#1…#N`，按当前渲染顺序（分组 path 排序 → 组内 startLine 排序后的扁平顺序）分配；筛选后重新编号，保证引用唯一。
- 实现：`ReportComments` 在 `filteredGroups` 扁平化时注入 `index`（不改 `RenderedComment` 类型则用 `{comment, index}` 包一层传给 `CommentItem`）。
- 空/未知 severity 不影响编号。

## 失败模式与兜底
- 未知 severity/category：色条回退 `border-border`，图标回退 `⚪`（沿用现有 `NEUTRAL_ICON`），不抛错。
- 长路径/长正文：路径 `truncate + title`，正文 `break-words`，不撑破卡片。
- 明暗主题：只用语义色（`destructive/border/muted/card`）+ Tailwind 标准色（orange/amber/sky），随 `globals.css` 双主题自动适配；amber 在深色下提亮一级。
- 筛选为空：保持现有“无匹配评论”文案不变。

## 任务清单（给实现 agent）
1. `src/components/report-comments.tsx`：`CommentItem` 卡片化 + `border-l-4` severity 色条映射 + 头部 `#N` + Badge 化标签；分组头条带化（图标+路径+计数 Badge）；`ul` 间距由分隔线模式改为卡片 `space-y-3`。
2. 编号透传：`filteredGroups` 渲染时计算全局 index 并传入 `CommentItem`（含 `id` 锚点）。
3. `SeverityTag/CategoryTag`：评估就地 Badge 化对列表页（`reviews/page.tsx`、`review-stats.tsx` 复用处）的影响；若有影响则仅在 `report-comments.tsx` 内封装评论专用标签，不动共享组件。
4. 自检：`npm run lint`、`npm run test` 通过；`npm run dev` 手测成功记录详情页（多文件多严重度、有/无筛选、浅/深主题、窄屏截断）。

## 验证
- 自动化：`npm run lint`、`npm run test`（现有 `report-detail` 用例不受影响；本次无新解析逻辑，不强制新增用例）。
- 手动（`npm run dev`，无头浏览器按 AGENTS.md，产物放 `.test_assets/`）：打开一条含多文件、多 severity 的 success 记录，对比修改前后截图；检查色条×4 档 + 未知档、文件名条带、筛选后重编号、深色模式可读性。
- 回归：failed/skipped/无评论记录页面无报告区块，不受影响。

## 未决/出界
- 整卡 severity 背景淡染、按 severity 默认排序、评论锚点跳转目录：本次不做（当前为整卡着色之外的轻量方案；排序会改变现有 path 分组语义）。
