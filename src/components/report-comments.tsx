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
import { SeverityTag, CategoryTag } from "@/components/review-stats"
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

function CommentItem({ comment }: { comment: RenderedComment }) {
  const c = comment
  const line =
    c.startLine != null
      ? c.endLine != null && c.endLine !== c.startLine
        ? `${c.path}:${c.startLine}-${c.endLine}`
        : `${c.path}:${c.startLine}`
      : c.path
  return (
    <li className="space-y-2 border-b pb-3 last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {c.severity && <SeverityTag value={c.severity} />}
        {c.category && <CategoryTag value={c.category} />}
        <span className="font-mono text-xs text-muted-foreground">{line}</span>
      </div>
      <p className="text-sm whitespace-pre-wrap">{c.content}</p>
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
          {filteredGroups.map((g) => (
            <div key={g.path} className="space-y-2">
              <p className="font-mono text-xs font-medium">{g.path}</p>
              <ul className="space-y-3 pl-3">
                {g.comments.map((c, i) => (
                  <CommentItem key={i} comment={c} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
