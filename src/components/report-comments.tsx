"use client"

import { useMemo, useState } from "react"
import type { ReportComment } from "@/lib/report-detail"
import { CATEGORY_LABEL, SEVERITY_LABEL, SEVERITY_ORDER } from "@/lib/ocr-stats"

export type RenderedComment = ReportComment & {
  existingHtml: string | null
  suggestionHtml: string | null
}

export type RenderedGroup = {
  path: string
  comments: RenderedComment[]
}

type ChipStyle = { active: string; inactive: string }

/** 严重度配色：危急红 / 高橙 / 中琥珀 / 低蓝；active=实底，inactive=浅色描边 */
const SEVERITY_STYLES: Record<string, ChipStyle> = {
  critical: {
    active: "border-red-700 bg-red-700 text-white",
    inactive: "border-red-300 text-red-700 dark:border-red-900 dark:text-red-400",
  },
  high: {
    active: "border-orange-600 bg-orange-600 text-white",
    inactive: "border-orange-300 text-orange-700 dark:border-orange-900 dark:text-orange-400",
  },
  medium: {
    active: "border-amber-500 bg-amber-500 text-black",
    inactive: "border-amber-300 text-amber-700 dark:border-amber-800 dark:text-amber-400",
  },
  low: {
    active: "border-sky-600 bg-sky-600 text-white",
    inactive: "border-sky-300 text-sky-700 dark:border-sky-900 dark:text-sky-400",
  },
}

/** 类别配色：按类别名映射色相；未知类别走中性色 */
const CATEGORY_STYLES: Record<string, ChipStyle> = {
  security: {
    active: "border-red-600 bg-red-600 text-white",
    inactive: "border-red-300 text-red-700 dark:border-red-900 dark:text-red-400",
  },
  bug: {
    active: "border-orange-500 bg-orange-500 text-white",
    inactive: "border-orange-300 text-orange-700 dark:border-orange-900 dark:text-orange-400",
  },
  performance: {
    active: "border-violet-600 bg-violet-600 text-white",
    inactive: "border-violet-300 text-violet-700 dark:border-violet-900 dark:text-violet-400",
  },
  maintainability: {
    active: "border-blue-600 bg-blue-600 text-white",
    inactive: "border-blue-300 text-blue-700 dark:border-blue-900 dark:text-blue-400",
  },
  style: {
    active: "border-pink-500 bg-pink-500 text-white",
    inactive: "border-pink-300 text-pink-700 dark:border-pink-900 dark:text-pink-400",
  },
  other: {
    active: "border-slate-500 bg-slate-500 text-white",
    inactive: "border-slate-300 text-slate-700 dark:border-slate-700 dark:text-slate-400",
  },
}

const NEUTRAL_STYLE: ChipStyle = {
  active: "border-primary bg-primary text-primary-foreground",
  inactive: "text-muted-foreground",
}

const severityStyle = (key: string): ChipStyle => SEVERITY_STYLES[key] ?? NEUTRAL_STYLE
const categoryStyle = (key: string): ChipStyle => CATEGORY_STYLES[key] ?? NEUTRAL_STYLE
const categoryLabel = (key: string): string => CATEGORY_LABEL[key] ?? key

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
      <div className="flex flex-wrap items-center gap-1.5">
        {c.severity && (
          <span
            className={`inline-flex items-center rounded-md border px-1.5 py-0 text-[10px] font-semibold ${severityStyle(c.severity).active}`}
          >
            {SEVERITY_LABEL[c.severity] ?? c.severity}
          </span>
        )}
        {c.category && (
          <span
            className={`inline-flex items-center rounded-md border px-1.5 py-0 text-[10px] font-semibold ${categoryStyle(c.category).active}`}
          >
            {categoryLabel(c.category)}
          </span>
        )}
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
  styleFor,
}: {
  label: string
  options: { key: string; label: string; count: number }[]
  value: string
  onChange: (key: string) => void
  styleFor: (key: string) => ChipStyle
}) {
  if (options.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <button
        type="button"
        onClick={() => onChange("all")}
        className={`rounded-md border px-1.5 py-0 text-[11px] ${
          value === "all"
            ? NEUTRAL_STYLE.active
            : NEUTRAL_STYLE.inactive
        }`}
      >
        全部
      </button>
      {options.map((o) => {
        const s = styleFor(o.key)
        return (
          <button
            key={o.key}
            type="button"
            onClick={() => onChange(o.key)}
            className={`rounded-md border px-1.5 py-0 text-[11px] ${
              value === o.key ? s.active : s.inactive
            }`}
          >
            {o.label} {o.count}
          </button>
        )
      })}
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
      label: SEVERITY_LABEL[k] ?? k,
      count: severityCounts[k],
    }))
  }, [severityCounts])

  const categoryOptions = useMemo(
    () =>
      Object.keys(categoryCounts)
        .sort((a, b) => categoryCounts[b] - categoryCounts[a] || a.localeCompare(b))
        .map((k) => ({ key: k, label: categoryLabel(k), count: categoryCounts[k] })),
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
          styleFor={severityStyle}
        />
        <FilterRow
          label="类别"
          options={categoryOptions}
          value={category}
          onChange={setCategory}
          styleFor={categoryStyle}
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
