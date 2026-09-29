"use client"

import { useMemo, useState } from "react"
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
}

export type RenderedGroup = {
  path: string
  comments: RenderedComment[]
}

const NEUTRAL_ICON = "⚪"

/** 筛选项：选中全亮 + 描环，未选中降低透明度；统一中性色（图标承担语义） */
function filterClassName(selected: boolean): string {
  return cn(
    "inline-flex items-center gap-1 rounded-md border px-1.5 py-0 text-[11px] transition-opacity",
    selected
      ? "border-primary bg-primary text-primary-foreground opacity-100 ring-2 ring-ring ring-offset-1 ring-offset-background"
      : "border-border bg-transparent text-muted-foreground opacity-55 hover:opacity-90",
  )
}

function CodeHtml({ html, label }: { html: string; label: string }) {
  return (
    <div>
      <p className="mb-1 text-[11px] font-medium text-muted-foreground">{label}</p>
      <div
        className="report-code max-h-72 overflow-auto rounded-md border text-xs"
        dangerouslySetInnerHTML={{ __html: html }}
      />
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

function CommentItem({ comment, index }: { comment: RenderedComment; index: number }) {
  const c = comment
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
      {c.existingHtml && <CodeHtml html={c.existingHtml} label="Existing Code" />}
      {c.suggestionHtml && <CodeHtml html={c.suggestionHtml} label="Suggested Change" />}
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
  severityCounts,
  categoryCounts,
}: {
  groups: RenderedGroup[]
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
                    return <CommentItem key={i} comment={c} index={nextIndex} />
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
