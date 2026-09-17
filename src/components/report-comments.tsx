"use client"

import { useMemo, useState } from "react"
import type { ReportComment } from "@/lib/report-detail"
import { CATEGORY_LABEL, SEVERITY_LABEL, SEVERITY_ORDER, orderCategoryKeys } from "@/lib/ocr-stats"

export type RenderedComment = ReportComment & {
  existingHtml: string | null
  suggestionHtml: string | null
}

export type RenderedGroup = {
  path: string
  comments: RenderedComment[]
}

/** 严重度配色：危急红 / 高橙 / 中琥珀 / 低蓝（实底，与评论徽标一致） */
const SEVERITY_STYLES: Record<string, string> = {
  critical: "border-red-700 bg-red-700 text-white",
  high: "border-orange-600 bg-orange-600 text-white",
  medium: "border-amber-500 bg-amber-500 text-black",
  low: "border-sky-600 bg-sky-600 text-white",
}

/** 类别配色：按类别名映射色相；未知类别走中性色 */
const CATEGORY_STYLES: Record<string, string> = {
  security: "border-red-600 bg-red-600 text-white",
  bug: "border-orange-500 bg-orange-500 text-white",
  performance: "border-violet-600 bg-violet-600 text-white",
  maintainability: "border-blue-600 bg-blue-600 text-white",
  style: "border-pink-500 bg-pink-500 text-white",
  other: "border-slate-500 bg-slate-500 text-white",
}

const NEUTRAL_CHIP = "border-primary bg-primary text-primary-foreground"

const severityStyle = (key: string): string => SEVERITY_STYLES[key] ?? NEUTRAL_CHIP
const categoryStyle = (key: string): string => CATEGORY_STYLES[key] ?? NEUTRAL_CHIP
const categoryLabel = (key: string): string => CATEGORY_LABEL[key] ?? key

/** 筛选按钮与列表徽标同为实底；选中项全亮 + 描环，未选中项降低透明度 */
function chipClassName(solid: string, selected: boolean): string {
  return `rounded-md border px-1.5 py-0 text-[11px] transition-opacity ${solid} ${
    selected
      ? "opacity-100 ring-2 ring-ring ring-offset-1 ring-offset-background"
      : "opacity-45 hover:opacity-80"
  }`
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
      <div className="flex flex-wrap items-center gap-1.5">
        {c.severity && (
          <span
            className={`inline-flex items-center rounded-md border px-1.5 py-0 text-[10px] font-semibold ${severityStyle(c.severity)}`}
          >
            {SEVERITY_LABEL[c.severity] ?? c.severity}
          </span>
        )}
        {c.category && (
          <span
            className={`inline-flex items-center rounded-md border px-1.5 py-0 text-[10px] font-semibold ${categoryStyle(c.category)}`}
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
  styleFor: (key: string) => string
}) {
  if (options.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <button type="button" onClick={() => onChange("all")} className={chipClassName(NEUTRAL_CHIP, value === "all")}>
        全部
      </button>
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          onClick={() => onChange(o.key)}
          className={chipClassName(styleFor(o.key), value === o.key)}
        >
          {o.label} {o.count}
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
      label: SEVERITY_LABEL[k] ?? k,
      count: severityCounts[k],
    }))
  }, [severityCounts])

  const categoryOptions = useMemo(
    () =>
      orderCategoryKeys(categoryCounts).map((k) => ({
        key: k,
        label: categoryLabel(k),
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
