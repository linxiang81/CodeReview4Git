import { Badge } from "@/components/ui/badge"
import {
  formatCategoryCounts,
  formatSeverityCounts,
  parseCountsJson,
  SEVERITY_LABEL,
  SEVERITY_ORDER,
} from "@/lib/ocr-stats"

function severityVariant(key: string): "default" | "secondary" | "destructive" | "outline" {
  if (key === "critical" || key === "high") return "destructive"
  if (key === "medium") return "default"
  if (key === "low") return "secondary"
  return "outline"
}

export { severityVariant }

/** 审核列表评论数旁的高/中/低小徽标；无统计时不渲染 */
export function SeverityBadges({ raw }: { raw: string | null }) {
  const counts = parseCountsJson(raw)
  if (!counts) return null
  const keys = [
    ...SEVERITY_ORDER.filter((k) => counts[k]),
    ...Object.keys(counts)
      .filter((k) => !SEVERITY_ORDER.includes(k as (typeof SEVERITY_ORDER)[number]))
      .sort(),
  ].filter((k) => counts[k] > 0)
  if (keys.length === 0) return null
  return (
    <div className="flex flex-wrap gap-1">
      {keys.map((k) => (
        <Badge key={k} variant={severityVariant(k)} className="px-1.5 py-0 text-[10px]">
          {SEVERITY_LABEL[k] ?? k} {counts[k]}
        </Badge>
      ))}
    </div>
  )
}

/** 详情页结果卡片的 severity/category 分布；无统计时不渲染 */
export function StatsSummary({
  severityRaw,
  categoryRaw,
}: {
  severityRaw: string | null
  categoryRaw: string | null
}) {
  const severityLine = formatSeverityCounts(parseCountsJson(severityRaw))
  const categoryLine = formatCategoryCounts(parseCountsJson(categoryRaw))
  if (!severityLine && !categoryLine) return null
  return (
    <div className="rounded-md bg-muted p-3 text-xs text-muted-foreground">
      {severityLine && <p>严重度: {severityLine}</p>}
      {categoryLine && <p>类别: {categoryLine}</p>}
    </div>
  )
}
