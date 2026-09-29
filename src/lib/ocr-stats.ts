export type Counts = Record<string, number>

export const SEVERITY_ORDER = ["critical", "high", "medium", "low"] as const

export const SEVERITY_LABEL: Record<string, string> = {
  critical: "危急",
  high: "高",
  medium: "中",
  low: "低",
}

/** 未知 severity/category 键的兜底图标 */
const NEUTRAL_ICON = "⚪"

/** 严重度图标：危急>高>中>低 */
export const SEVERITY_ICON: Record<string, string> = {
  critical: "🔴",
  high: "🟠",
  medium: "🟡",
  low: "🔵",
}

/** 类别图标：按类别语义固定映射（类别无严重度之分） */
export const CATEGORY_ICON: Record<string, string> = {
  security: "🔐",
  bug: "🐞",
  performance: "⚡",
  maintainability: "🧩",
  style: "🎨",
  documentation: "📄",
  other: "📦",
}

export const CATEGORY_LABEL: Record<string, string> = {
  security: "安全",
  bug: "缺陷",
  performance: "性能",
  maintainability: "可维护性",
  style: "风格",
  documentation: "文档",
  other: "其他",
}

export const CATEGORY_ORDER = [
  "security",
  "bug",
  "performance",
  "maintainability",
  "style",
  "documentation",
  "other",
] as const

/** 类别键排序：按优先级（安全>缺陷>性能>可维护性>风格>文档>其他），未知键按字母序追加；仅保留 >0 项 */
export function orderCategoryKeys(counts: Counts): string[] {
  return [
    ...CATEGORY_ORDER.filter((k) => counts[k]),
    ...Object.keys(counts)
      .filter((k) => !CATEGORY_ORDER.includes(k as (typeof CATEGORY_ORDER)[number]))
      .sort(),
  ].filter((k) => counts[k] > 0)
}

/** 聚合 OCR comments 的 severity/category；未知值原样计入（trim + 小写归一） */
export function aggregateComments(comments: unknown): { severity: Counts; category: Counts } {
  const severity: Counts = {}
  const category: Counts = {}
  if (!Array.isArray(comments)) return { severity, category }
  for (const c of comments) {
    if (!c || typeof c !== "object") continue
    const rec = c as Record<string, unknown>
    if (typeof rec.severity === "string" && rec.severity.trim()) {
      const k = rec.severity.trim().toLowerCase()
      severity[k] = (severity[k] ?? 0) + 1
    }
    if (typeof rec.category === "string" && rec.category.trim()) {
      const k = rec.category.trim().toLowerCase()
      category[k] = (category[k] ?? 0) + 1
    }
  }
  return { severity, category }
}

/** 解析入库的 JSON 计数列；无有效项（NULL/空/解析失败）返回 null */
export function parseCountsJson(raw: string | null | undefined): Counts | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null
    const entries = Object.entries(parsed as Record<string, unknown>).filter(
      ([, v]) => typeof v === "number" && Number.isFinite(v) && v > 0,
    )
    if (entries.length === 0) return null
    return Object.fromEntries(entries) as Counts
  } catch {
    return null
  }
}

/** 格式化选项：markdown=true 时逐项加图标，危急项额外加粗（仅 IM 推送使用） */
export type CountsFormatOptions = { markdown?: boolean }

/** 严重度文案：高 x / 中 y / 低 z（仅 >0 项；未知键按字母序追加）
 *  opts.markdown=true 时逐项加图标，危急项整项加粗（IM 推送用） */
export function formatSeverityCounts(
  counts: Counts | null,
  opts?: CountsFormatOptions,
): string | null {
  if (!counts) return null
  const keys = [
    ...SEVERITY_ORDER.filter((k) => counts[k]),
    ...Object.keys(counts)
      .filter((k) => !SEVERITY_ORDER.includes(k as (typeof SEVERITY_ORDER)[number]))
      .sort(),
  ].filter((k) => counts[k] > 0)
  if (keys.length === 0) return null
  return keys
    .map((k) => {
      const item = `${SEVERITY_LABEL[k] ?? k} ${counts[k]}`
      if (!opts?.markdown) return item
      const withIcon = `${SEVERITY_ICON[k] ?? NEUTRAL_ICON} ${item}`
      return k === "critical" ? `**${withIcon}**` : withIcon
    })
    .join(" / ")
}

/** 类别文案：安全 1, 缺陷 2（按优先级排序，仅 >0 项；未知键原样显示）
 *  opts.markdown=true 时逐项加图标（IM 推送用） */
export function formatCategoryCounts(
  counts: Counts | null,
  opts?: CountsFormatOptions,
): string | null {
  if (!counts) return null
  const keys = orderCategoryKeys(counts)
  if (keys.length === 0) return null
  return keys
    .map((k) => {
      const item = `${CATEGORY_LABEL[k] ?? k} ${counts[k]}`
      if (!opts?.markdown) return item
      return `${CATEGORY_ICON[k] ?? NEUTRAL_ICON} ${item}`
    })
    .join(", ")
}
