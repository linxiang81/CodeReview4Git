export type ReportMode = "week" | "month" | "custom"

export type ReportPeriod = "current" | "previous"

export type DateRange = { start: Date; endExclusive: Date }

export type SearchParams = Record<string, string | string[] | undefined>

export type ResolvedRange = {
  mode: ReportMode
  start: Date
  endExclusive: Date
  startDay: string
  endDay: string
  label: string
  error?: string
  prevHref: string | null
  nextHref: string | null
  nextDisabled: boolean
}

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_SPAN_DAYS = 366

export function addDays(d: Date, n: number): Date {
  const r = new Date(d)
  r.setDate(r.getDate() + n)
  return r
}

export function addMonths(d: Date, n: number): Date {
  const r = new Date(d)
  r.setMonth(r.getMonth() + n)
  return r
}

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

export function formatDay(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

export function parseDay(s: string | null | undefined): Date | null {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null
  const [y, m, d] = s.split("-").map(Number)
  const dt = new Date(y, m - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null
  return dt
}

export function weekRange(anchor: Date): DateRange {
  // 自然周：周一 ~ 周日（服务器本地时区）
  const d = startOfDay(anchor)
  const day = d.getDay() === 0 ? 7 : d.getDay()
  const start = new Date(d)
  start.setDate(d.getDate() - (day - 1))
  return { start, endExclusive: addDays(start, 7) }
}

export function monthRange(anchor: Date): DateRange {
  const start = new Date(anchor.getFullYear(), anchor.getMonth(), 1)
  const endExclusive = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1)
  return { start, endExclusive }
}

export function resolvePushPeriod(now: Date, period: ReportPeriod): DateRange {
  const current = weekRange(now)
  if (period === "previous") {
    // 始终相对触发时刻的紧邻上一自然周：周日晚触发推上上周，周一早触发推刚结束的一周
    return weekRange(addDays(current.start, -7))
  }
  return current
}

export function isRangeError(value: DateRange | { error: string }): value is { error: string } {
  return "error" in value
}

export function parseCustomRange(
  startRaw: string | null | undefined,
  endRaw: string | null | undefined,
): DateRange | { error: string } {
  if (!startRaw || !endRaw) return { error: "请选择开始与结束日期" }
  const start = parseDay(startRaw)
  if (!start) return { error: `开始日期无效: ${startRaw}` }
  const end = parseDay(endRaw)
  if (!end) return { error: `结束日期无效: ${endRaw}` }
  if (start.getTime() > end.getTime()) return { error: "开始日期不能晚于结束日期" }
  const endExclusive = addDays(end, 1)
  const spanDays = Math.round((endExclusive.getTime() - start.getTime()) / DAY_MS)
  if (spanDays > MAX_SPAN_DAYS) return { error: `查询跨度不能超过 ${MAX_SPAN_DAYS} 天` }
  return { start, endExclusive }
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function parseMode(raw: string | undefined): ReportMode {
  return raw === "month" || raw === "custom" || raw === "week" ? raw : "week"
}

function withDays(range: DateRange, mode: ReportMode, extra?: Partial<ResolvedRange>): ResolvedRange {
  const startDay = formatDay(range.start)
  const endDay = formatDay(addDays(range.endExclusive, -1))
  return {
    mode,
    start: range.start,
    endExclusive: range.endExclusive,
    startDay,
    endDay,
    label: `${startDay} ~ ${endDay}`,
    prevHref: null,
    nextHref: null,
    nextDisabled: false,
    ...extra,
  }
}

export function resolveRange(searchParams: SearchParams, today: Date): ResolvedRange {
  const mode = parseMode(first(searchParams.mode))
  const todayStart = startOfDay(today)

  if (mode === "custom") {
    const parsed = parseCustomRange(first(searchParams.start), first(searchParams.end))
    if (isRangeError(parsed)) {
      return withDays(weekRange(todayStart), "custom", { error: parsed.error })
    }
    return withDays(parsed, "custom")
  }

  const parsedAnchor = parseDay(first(searchParams.date))
  const anchor =
    parsedAnchor && parsedAnchor.getTime() <= todayStart.getTime() ? parsedAnchor : todayStart
  const range = mode === "week" ? weekRange(anchor) : monthRange(anchor)
  const prevAnchor = mode === "week" ? addDays(range.start, -7) : addMonths(range.start, -1)
  const nextAnchor = mode === "week" ? addDays(range.start, 7) : addMonths(range.start, 1)
  return withDays(range, mode, {
    prevHref: `/reports?mode=${mode}&date=${formatDay(prevAnchor)}`,
    nextHref: `/reports?mode=${mode}&date=${formatDay(nextAnchor)}`,
    nextDisabled: range.endExclusive.getTime() > todayStart.getTime(),
  })
}
