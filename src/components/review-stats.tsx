import { cn } from "@/lib/utils"
import {
  CATEGORY_ICON,
  CATEGORY_LABEL,
  orderCategoryKeys,
  parseCountsJson,
  SEVERITY_ICON,
  SEVERITY_LABEL,
  SEVERITY_ORDER,
  type Counts,
} from "@/lib/ocr-stats"

const NEUTRAL_ICON = "⚪"

function severityKeys(counts: Counts): string[] {
  return [
    ...SEVERITY_ORDER.filter((k) => counts[k]),
    ...Object.keys(counts)
      .filter((k) => !SEVERITY_ORDER.includes(k as (typeof SEVERITY_ORDER)[number]))
      .sort(),
  ].filter((k) => counts[k] > 0)
}

/** 单个严重度标签（图标与推送一致；critical 加粗+红色） */
export function SeverityTag({ value }: { value: string }) {
  return (
    <span
      className={cn(
        "whitespace-nowrap",
        value === "critical" ? "font-semibold text-destructive" : "text-muted-foreground",
      )}
    >
      {SEVERITY_ICON[value] ?? NEUTRAL_ICON} {SEVERITY_LABEL[value] ?? value}
    </span>
  )
}

/** 单个类别标签（图标与推送一致） */
export function CategoryTag({ value }: { value: string }) {
  return (
    <span className="whitespace-nowrap text-muted-foreground">
      {CATEGORY_ICON[value] ?? NEUTRAL_ICON} {CATEGORY_LABEL[value] ?? value}
    </span>
  )
}

/** 严重度统计项：图标 + 标签 + 计数（showLabel=false 时仅图标 + 计数） */
export function SeverityItems({ counts, showLabel = true }: { counts: Counts; showLabel?: boolean }) {
  const keys = severityKeys(counts)
  if (keys.length === 0) return null
  return (
    <>
      {keys.map((k) => (
        <span
          key={k}
          className={cn(
            "whitespace-nowrap",
            k === "critical" ? "font-semibold text-destructive" : "text-muted-foreground",
          )}
        >
          {SEVERITY_ICON[k] ?? NEUTRAL_ICON}{" "}
          {showLabel ? `${SEVERITY_LABEL[k] ?? k} ${counts[k]}` : counts[k]}
        </span>
      ))}
    </>
  )
}

/** 类别统计项：图标 + 标签 + 计数（showLabel=false 时仅图标 + 计数） */
export function CategoryItems({ counts, showLabel = true }: { counts: Counts; showLabel?: boolean }) {
  const keys = orderCategoryKeys(counts)
  if (keys.length === 0) return null
  return (
    <>
      {keys.map((k) => (
        <span key={k} className="whitespace-nowrap text-muted-foreground">
          {CATEGORY_ICON[k] ?? NEUTRAL_ICON}{" "}
          {showLabel ? `${CATEGORY_LABEL[k] ?? k} ${counts[k]}` : counts[k]}
        </span>
      ))}
    </>
  )
}

/** 审核列表「评论数」列：总数居左（带分数式），右侧上严重度、下类别；列表项仅图标 + 计数 */
export function CommentBreakdown({
  total,
  severityRaw,
  categoryRaw,
}: {
  total: number | null
  severityRaw: string | null
  categoryRaw: string | null
}) {
  if (total == null) return <span className="text-muted-foreground">-</span>
  const sev = parseCountsJson(severityRaw)
  const cat = parseCountsJson(categoryRaw)
  if (total === 0 && !sev && !cat) {
    return <span className="text-muted-foreground">0</span>
  }
  if (!sev && !cat) {
    return <span className="text-base font-semibold tabular-nums leading-none">{total}</span>
  }
  return (
    <div className="flex items-center gap-2">
      <span className="text-base font-semibold tabular-nums leading-none">{total}</span>
      <div className="flex flex-col gap-0.5 text-xs">
        {sev && (
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <SeverityItems counts={sev} showLabel={false} />
          </div>
        )}
        {cat && (
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <CategoryItems counts={cat} showLabel={false} />
          </div>
        )}
      </div>
    </div>
  )
}

/** 详情页结果卡片的 severity/category 分布；图标与推送一致；无统计时不渲染 */
export function StatsSummary({
  severityRaw,
  categoryRaw,
}: {
  severityRaw: string | null
  categoryRaw: string | null
}) {
  const sev = parseCountsJson(severityRaw)
  const cat = parseCountsJson(categoryRaw)
  if (!sev && !cat) return null
  return (
    <div className="space-y-1 rounded-md bg-muted p-3 text-xs">
      {sev && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-muted-foreground">严重度</span>
          <SeverityItems counts={sev} />
        </div>
      )}
      {cat && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-muted-foreground">类别</span>
          <CategoryItems counts={cat} />
        </div>
      )}
    </div>
  )
}
