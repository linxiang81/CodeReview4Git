"use client"

import { Fragment, useMemo, useState, type CSSProperties } from "react"
import { Minus, Plus } from "lucide-react"
import type { ReportComment } from "@/lib/report-detail"
import {
  CATEGORY_ICON,
  CATEGORY_LABEL,
  SEVERITY_ICON,
  SEVERITY_LABEL,
  SEVERITY_ORDER,
  orderCategoryKeys,
} from "@/lib/ocr-stats"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"

export type RenderedComment = ReportComment & {
  existingHtml: string | null
  suggestionHtml: string | null
  existingLines: number | null
  suggestionLines: number | null
  existingLineStart: number | null
}

export type RenderedGroup = {
  path: string
  comments: RenderedComment[]
}

const NEUTRAL_ICON = "⚪"

/** 超过该行数则默认折叠 */
const FOLD_LINE_THRESHOLD = 20

/** 语义配色：现有=玫瑰（减），建议=翠绿（加）；图标冗余表达，不单靠颜色 */
const TONE = {
  existing: {
    border: "border-rose-500/30 dark:border-rose-400/30",
    header: "bg-rose-500/10 text-rose-700 dark:bg-rose-400/15 dark:text-rose-300",
    body: "bg-rose-500/[0.04] dark:bg-rose-400/[0.06]",
    icon: Minus,
  },
  suggested: {
    border: "border-emerald-500/30 dark:border-emerald-400/30",
    header:
      "bg-emerald-500/10 text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300",
    body: "bg-emerald-500/[0.04] dark:bg-emerald-400/[0.06]",
    icon: Plus,
  },
} as const

type Tone = keyof typeof TONE

/** 筛选项：选中全亮 + 描环，未选中降低透明度；统一中性色（图标承担语义） */
function filterClassName(selected: boolean): string {
  return cn(
    "inline-flex items-center gap-1 rounded-md border px-1.5 py-0 text-[11px] transition-opacity",
    selected
      ? "border-primary bg-primary text-primary-foreground opacity-100 ring-2 ring-ring ring-offset-1 ring-offset-background"
      : "border-border bg-transparent text-muted-foreground opacity-55 hover:opacity-90",
  )
}

/** 行区间提示：L8 / L6–12 */
function lineRangeHint(startLine: number | null, endLine: number | null): string | null {
  if (startLine == null) return null
  return endLine != null && endLine !== startLine ? `L${startLine}–${endLine}` : `L${startLine}`
}

function CodeBlock({
  code,
  html,
  lines,
  tone,
  label,
  hint,
  lineStart,
}: {
  code: string | null
  html: string | null
  lines: number | null
  tone: Tone
  label: string
  hint: string | null
  lineStart: number | null
}) {
  const [expanded, setExpanded] = useState(false)
  const t = TONE[tone]
  const Icon = t.icon
  const numbered = lineStart != null
  const foldable = lines != null && lines > FOLD_LINE_THRESHOLD

  return (
    <div className={cn("overflow-hidden rounded-md border", t.border)}>
      <div
        className={cn(
          "flex items-center gap-1.5 border-b px-2 py-1 text-[11px] font-medium",
          t.header,
        )}
      >
        <Icon className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="shrink-0">{label}</span>
        {hint && <span className="font-mono opacity-70">{hint}</span>}
        {foldable && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="ml-auto shrink-0 rounded px-1 underline-offset-2 hover:underline"
          >
            {expanded ? "收起" : `展开全部 (${lines} 行)`}
          </button>
        )}
      </div>
      <div
        className={cn(
          "report-code text-xs",
          numbered && "has-lines",
          t.body,
          foldable && !expanded && "max-h-72 overflow-hidden",
        )}
        style={
          lineStart != null ? ({ "--ln-start": lineStart - 1 } as CSSProperties) : undefined
        }
        dangerouslySetInnerHTML={html ? { __html: html } : undefined}
      >
        {!html && code != null ? (
          <pre tabIndex={0}><code>{code.split("\n").map((line, index) => (
            <Fragment key={index}>
              {index > 0 && "\n"}<span className="line">{line}</span>
            </Fragment>
          ))}</code></pre>
        ) : undefined}
      </div>
    </div>
  )
}

/** 评论卡片左侧严重度色条（语义色 + Tailwind 标准色，随双主题自动适配） */
function severityBorderClassName(severity?: string | null): string {
  switch (severity) {
    case "critical":
      return "border-l-destructive"
    case "high":
      return "border-l-orange-500"
    case "medium":
      return "border-l-amber-400 dark:border-l-amber-300"
    case "low":
      return "border-l-sky-500"
    default:
      return "border-l-border"
  }
}

/** 评论专用严重度标签（局部封装，不动 review-stats.tsx 共享组件避免波及列表页） */
function CommentSeverityTag({ value }: { value: string }) {
  return (
    <Badge
      variant={value === "critical" ? "destructive" : "outline"}
      className="gap-1 text-[11px] whitespace-nowrap"
    >
      {SEVERITY_ICON[value] ?? NEUTRAL_ICON} {SEVERITY_LABEL[value] ?? value}
    </Badge>
  )
}

/** 评论专用类别标签（局部封装） */
function CommentCategoryTag({ value }: { value: string }) {
  return (
    <Badge variant="outline" className="gap-1 text-[11px] whitespace-nowrap">
      {CATEGORY_ICON[value] ?? NEUTRAL_ICON} {CATEGORY_LABEL[value] ?? value}
    </Badge>
  )
}

function CommentItem({ comment, index, plainCode }: {
  comment: RenderedComment
  index: number
  plainCode: boolean
}) {
  const c = comment
  const existingCode = plainCode ? c.existingCode : null
  const suggestionCode = plainCode ? c.suggestionCode : null
  const line =
    c.startLine != null
      ? c.endLine != null && c.endLine !== c.startLine
        ? `${c.path}:${c.startLine}-${c.endLine}`
        : `${c.path}:${c.startLine}`
      : c.path
  return (
    <li
      id={`comment-${index}`}
      className={cn(
        "space-y-2 overflow-hidden rounded-lg border border-l-4 bg-card p-3 break-words shadow-xs",
        severityBorderClassName(c.severity),
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="text-xs font-semibold tabular-nums">#{index}</span>
        {c.severity && <CommentSeverityTag value={c.severity} />}
        {c.category && <CommentCategoryTag value={c.category} />}
        <span className="font-mono text-xs break-all text-muted-foreground">{line}</span>
      </div>
      <p className="text-sm break-words whitespace-pre-wrap">{c.content}</p>
      {(c.existingHtml || c.suggestionHtml || existingCode || suggestionCode) && (
        <div className="space-y-2">
          {(c.existingHtml || existingCode) && (
            <CodeBlock
              code={existingCode}
              html={c.existingHtml}
              lines={c.existingLines}
              tone="existing"
              label="现有代码"
              hint={lineRangeHint(c.startLine, c.endLine)}
              lineStart={c.existingLineStart}
            />
          )}
          {(c.suggestionHtml || suggestionCode) && (
            <CodeBlock
              code={suggestionCode}
              html={c.suggestionHtml}
              lines={c.suggestionLines}
              tone="suggested"
              label="建议修改"
              hint={
                lineRangeHint(c.startLine, c.endLine)
                  ? `替换 ${lineRangeHint(c.startLine, c.endLine)}`
                  : null
              }
              lineStart={null}
            />
          )}
        </div>
      )}
    </li>
  )
}

function FilterRow({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: { key: string; icon: string; label: string; count: number }[]
  value: string
  onChange: (key: string) => void
}) {
  if (options.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <button type="button" onClick={() => onChange("all")} className={filterClassName(value === "all")}>
        全部
      </button>
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          onClick={() => onChange(o.key)}
          className={filterClassName(value === o.key)}
        >
          {o.icon} {o.label} {o.count}
        </button>
      ))}
    </div>
  )
}

/** 报告评论列表：severity/category 客户端筛选，代码块由服务端预高亮 */
export function ReportComments({
  groups,
  plainCode = false,
  severityCounts,
  categoryCounts,
}: {
  groups: RenderedGroup[]
  plainCode?: boolean
  severityCounts: Record<string, number>
  categoryCounts: Record<string, number>
}) {
  const [severity, setSeverity] = useState("all")
  const [category, setCategory] = useState("all")

  const severityOptions = useMemo(() => {
    const keys = [
      ...SEVERITY_ORDER.filter((k) => severityCounts[k]),
      ...Object.keys(severityCounts).filter(
        (k) => !SEVERITY_ORDER.includes(k as (typeof SEVERITY_ORDER)[number]),
      ),
    ]
    return keys.map((k) => ({
      key: k,
      icon: SEVERITY_ICON[k] ?? NEUTRAL_ICON,
      label: SEVERITY_LABEL[k] ?? k,
      count: severityCounts[k],
    }))
  }, [severityCounts])

  const categoryOptions = useMemo(
    () =>
      orderCategoryKeys(categoryCounts).map((k) => ({
        key: k,
        icon: CATEGORY_ICON[k] ?? NEUTRAL_ICON,
        label: CATEGORY_LABEL[k] ?? k,
        count: categoryCounts[k],
      })),
    [categoryCounts],
  )

  const filteredGroups = groups
    .map((g) => ({
      ...g,
      comments: g.comments.filter(
        (c) =>
          (severity === "all" || c.severity === severity) &&
          (category === "all" || c.category === category),
      ),
    }))
    .filter((g) => g.comments.length > 0)

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:gap-6">
        <FilterRow
          label="严重度"
          options={severityOptions}
          value={severity}
          onChange={setSeverity}
        />
        <FilterRow
          label="类别"
          options={categoryOptions}
          value={category}
          onChange={setCategory}
        />
      </div>
      {filteredGroups.length === 0 ? (
        <p className="text-sm text-muted-foreground">无匹配评论</p>
      ) : (
        <div className="space-y-4">
          {(() => {
            let nextIndex = 0
            return filteredGroups.map((g) => (
              <div key={g.path} className="space-y-3">
                <div
                  className="flex items-center gap-2 rounded-md border bg-muted px-2.5 py-1.5"
                >
                  <span aria-hidden="true" className="shrink-0 text-xs">
                    📄
                  </span>
                  <span
                    title={g.path}
                    className="min-w-0 flex-1 truncate font-mono text-xs font-semibold"
                  >
                    {g.path}
                  </span>
                  <Badge variant="secondary" className="shrink-0 text-[11px]">
                    {g.comments.length} 条
                  </Badge>
                </div>
                <ul className="space-y-3 pl-1 sm:pl-3">
                  {g.comments.map((c, i) => {
                    nextIndex += 1
                    return <CommentItem key={i} comment={c} index={nextIndex} plainCode={plainCode} />
                  })}
                </ul>
              </div>
            ))
          })()}
        </div>
      )}
    </div>
  )
}
