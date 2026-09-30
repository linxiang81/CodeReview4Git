# 审核评论：Existing / Suggested 代码块的区分度与排版

## 背景与根因

评论卡里的两段代码块来自 `src/components/report-comments.tsx`，两处都走同一个 `CodeHtml`（当前 38-48 行）：

- **两块看不出区别**：`CodeHtml` 只有一个 `rounded-md border` + `.report-code`，两块用的是**完全相同**的样式，唯一的差别只有文字标签。
- **shiki 自带底色压掉了任何底色区分**：`highlight()` 用 `defaultColor: false`（`src/components/shiki-code.tsx:101-108`），但 shiki 仍会在 `<pre class="shiki">` 上输出**内联** `style="background-color:#fff;--shiki-light-bg:#fff;..."`（`@shikijs/core` `rootStyle = [fg, bg].join(";")`）。所以即使给外层加彩色背景也会被内联样式盖掉——这正是"OCR 原页有底色区分、本软件没有"的直接原因。`globals.css:122-127` 里的 `background-color: var(--shiki-*)` 规则其实也是多余的（内联已生效）。
- **代码贴边无内边距**：`pre` 没有任何 padding，代码文字直接顶在边框上。
- **行号是假的**：CSS counter 从 1 开始，两块都显示 1..n。但 `existing_code` 的行数与 `start_line`–`end_line` 区间在真实数据里是**完全一致**的（已核对 `data/reviews/*.json`，如 14.json `auth_handler.py` 7 行 ↔ 6–12），完全可以显示真实行号；而 `suggestion_code` 是替换片段，1..n 行号没有意义。

## 范围

**只改两个代码块的呈现**。评论正文（`c.content`）不动 —— 它已经有 `whitespace-pre-wrap`（`report-comments.tsx:109`），换行是保留的，不引入 Markdown 解析、不新增依赖。

## 已确认的设计决策

| 决策 | 结论 |
| --- | --- |
| 两块的关系 | 纵向堆叠，**始终同时可见**（不折叠、不做 Tab 切换） |
| 区分手段 | 语义配色：现有=玫瑰色，建议=翠绿；各自带彩色标题条 + `−`/`＋` 图标（符号冗余，不单靠颜色） |
| 语法高亮 | **保留** shiki token 颜色，但**去掉它自带的内联底色**，底色改由我们的语义色控制 |
| 行号 | 只有「现有代码」显示**真实行号**（从 `start_line` 起算）；「建议修改」不显示行号 |
| 超长代码 | 超过 20 行时限高折叠，标题条右侧给「展开全部 (N 行) / 收起」 |
| 标签语言 | 改中文：「现有代码」「建议修改」 |
| 渲染位置 | 不变，仍在 `page.tsx` 服务端预渲染后传给 client 组件 |

## 改动清单

### 1. `src/components/shiki-code.tsx`

`highlight()` 的 `codeToHtml` 增加 `rootStyle: false`：`<pre>` 上不再输出内联 `style`，因此不再有内联 `background-color`（背景色交给语义底色），同时彻底避免与内联样式抢背景。token 颜色不受影响——`defaultColor: false` 时每个 token span 自带 `--shiki-light` / `--shiki-dark` 变量。

```ts
return highlighter.codeToHtml(code, {
  lang: langFromPath(path),
  themes: { light: "github-light", dark: "github-dark" },
  defaultColor: false,
  rootStyle: false,
})
```

### 2. `src/app/globals.css`（替换当前 113-143 行的 shiki 段）

```css
/* shiki 双主题：只取 token 颜色；pre 无内联底色，背景由 .report-code 的语义底色决定 */
.report-code .shiki span {
  color: var(--shiki-light);
}
.dark .report-code .shiki span {
  color: var(--shiki-dark);
}
/* 代码内边距 + 长行折行（不横向滚动，保证行号列始终可见） */
.report-code .shiki {
  padding: 0.625rem 0.75rem;
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
/* 行号：仅 has-lines 变体生成；起点由 --ln-start 给出（真实文件行号） */
.report-code.has-lines .shiki code {
  counter-reset: line var(--ln-start, 0);
}
.report-code.has-lines .shiki .line::before {
  counter-increment: line;
  content: counter(line);
  display: inline-block;
  min-width: 1.75rem;
  margin-right: 0.75rem;
  text-align: right;
  color: var(--muted-foreground);
  opacity: 0.65;
  user-select: none;
}
```

要点：
- **删掉** `background-color: var(--shiki-light-bg)` / `--shiki-dark-bg` 两条规则。
- 行号规则从 `.report-code .shiki code`（无修饰类）改为 `.report-code.has-lines ...`，Suggested 块因此完全没有行号伪元素，不需要额外隐藏逻辑。
- `min-width` 代替固定 `width: 1.5rem`，三位数行号不会撑破布局。

### 3. `src/lib/code-block.ts`（新增，含单测 `code-block.test.ts`）

两个纯函数，服务端调用：

- `countLines(code: string): number` —— `code.split("\n").length`。
- `existingLineStart(existingCode, startLine, endLine): number | null` —— 仅当 `startLine != null && countLines(existingCode) === endLine - startLine + 1` 时返回 `startLine`，否则返回 `null`（LLM 输出不可信，行数与区间不符时宁可不显示行号）。注意 `endLine` 缺失时用 `startLine` 兜底比较（`endLine ?? startLine`）。

单测覆盖：一致 / 不一致 / 单行 / `end_line` 缺失 / `start_line` 缺失 五种情况。

### 4. `src/app/(app)/reviews/[id]/page.tsx`

在已有的 `Promise.all` 预渲染里（当前 78-93 行）额外算出并透传：

- `existingLines` / `suggestionLines`：`countLines(...)`（折叠阈值判断）
- `existingLineStart`：`existingLineStart(c.existingCode, c.startLine, c.endLine)`

`highlight()` 的失败兜底 `.catch(() => null)` 保持不变（此时该块不渲染）。

### 5. `src/components/report-comments.tsx`

- `RenderedComment` 增加 `existingLines: number | null`、`suggestionLines: number | null`、`existingLineStart: number | null`。
- 用新的 `CodeBlock` 组件替换 `CodeHtml`，由 `useState` 管理展开状态；`ReportComments` 本身是 `"use client"`，无需额外处理。
- 建议结构（`tone` 决定配色与图标）：

```tsx
const FOLD_LINE_THRESHOLD = 20

const TONE = {
  existing: {
    border: "border-rose-500/30 dark:border-rose-400/30",
    header: "bg-rose-500/10 text-rose-700 dark:bg-rose-400/15 dark:text-rose-300",
    body: "bg-rose-500/[0.04] dark:bg-rose-400/[0.06]",
    icon: Minus,
  },
  suggested: {
    border: "border-emerald-500/30 dark:emerald-400/30",
    header: "bg-emerald-500/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300",
    body: "bg-emerald-500/[0.04] dark:bg-emerald-400/[0.06]",
    icon: Plus,
  },
} as const
```

`CodeBlock` 渲染：

```
┌─ 现有代码  L6–12 ─────────────────────── [展开全部 (24 行)] ┐   ← 玫瑰标题条 + Minus 图标
│  6  query = (                                            │   ← 玫瑰淡底 + 真实行号
│  7      "SELECT * FROM users WHERE name='"                │
└──────────────────────────────────────────────────────────┘
┌─ 建议修改  替换 L6–12 ─────────────────────────────────────┐   ← 翠绿标题条 + Plus 图标
│  query = "SELECT * FROM users WHERE name=%s"              │   ← 翠绿淡底，无行号
└──────────────────────────────────────────────────────────┘
```

- 外层：`overflow-hidden rounded-md border` + tone.border
- 标题条：`flex items-center gap-1.5 border-b px-2 py-1 text-[11px]` + tone.header；图标用 lucide `Minus` / `Plus`（`size-3.5`，与仓库现有 lucide 用法一致）；`hint` 用 `font-mono opacity-70`；展开按钮 `ml-auto`
- 代码体：`cn("report-code text-xs", numbered && "has-lines", tone.body, foldable && !expanded && "max-h-72 overflow-hidden")`，`numbered` 时通过内联 `style={{ "--ln-start": lineStart - 1 } as CSSProperties}` 传真实起点
- 标签：`现有代码` / `建议修改`；hint：Existing 为 `L8` 或 `L6–12`，Suggested 为 `替换 L6–12`（仅当 `startLine` 已知时显示）
- `CommentItem` 里两块用一个 `space-y-2` 的容器包住（作为一组"改动对照"），任一为空时不渲染空壳
- 图标从 `lucide-react` 引入

## 边界与失败模式

- **只有一段代码**（`existing_code` 或 `suggestion_code` 为 null）：只渲染一块，标题条与折叠逻辑不变。已确认本地报告数据里两字段都非空，但类型仍是 nullable，代码必须容错。
- **行数与行号区间不符**：`existingLineStart` 返回 `null` → 不显示行号（不显示错误行号）。
- **超长代码**：折叠只是限高 + 隐藏溢出，完整 HTML 已在服务端生成，展开无需二次渲染。
- **行号横向可见性**：`white-space: pre-wrap` 让长行折行，行号列不会被横向滚动带走；折行后的续行不重复行号（正常行为）。
- **shiki 高亮失败**：`highlight()` 已 `.catch(() => null)` → 该块不渲染，其余内容不受影响。
- **深浅色**：`rose`/`emerald` 均给 `dark:` 变体；shiki token 色由 `.dark` 下的 `--shiki-dark` 接管，语义底色用低透明度叠加在 `--card` 上，不影响 token 可读性。

## 验证

1. `npx tsc --noEmit`、`npm run lint`、`npm test`（含新增 `code-block.test.ts`）全绿。
2. `npm run dev`（按 `AGENTS.md` 用 `docs/test-environments.md` 的环境与 `.env` 真实值），**无头浏览器**打开 `/reviews/11`：
   - 两块底色与标题条明显可区分（浅色 + 深色各截一张）→ `.test_assets/review-11-comments-light.png` / `-dark.png`
   - 「现有代码」行号从 8 起（11.json 第一条评论 `start_line: 8`），第二条从 6 起
   - 「建议修改」无行号
   - 代码与边框之间有内边距
   - 超 20 行的块（14.json `auth_handler.py` 那条 7 行不触发；构造/找更长的报告验证）出现「展开全部」按钮且可切换
3. 再看 `/reviews/12`（中文正文）与一条只有单侧代码的记录，确认没有空壳/错位。

## 不做

- 评论正文 Markdown 解析（已确认正文换行正常，不需要）
- 评论卡整体布局、筛选器、文件分组的改动
- 新增任何依赖

## 文档

在 `AGENTS.md` 的「实现要点（踩坑记录）」补一条：shiki `defaultColor: false` 仍会给 `<pre>` 输出内联 `background-color`，要去掉必须传 `rootStyle: false`（CSS 无法覆盖内联样式），否则语义底色永远不生效。`README.md` 面向使用者，不动。
