import { describe, it, expect } from "vitest"
import {
  addDays,
  addMonths,
  formatDay,
  isRangeError,
  monthRange,
  parseCustomRange,
  parseDay,
  resolvePushPeriod,
  resolveRange,
  weekRange,
} from "./report-range"

function d(y: number, m: number, day: number, h = 0, min = 0): Date {
  return new Date(y, m - 1, day, h, min, 0, 0)
}

function q(href: string | null): URLSearchParams {
  return new URL(href ?? "", "http://test.local").searchParams
}

describe("weekRange", () => {
  it("anchors Monday and Sunday to the same natural week", () => {
    const monday = weekRange(d(2026, 9, 14)) // 周一
    expect(formatDay(monday.start)).toBe("2026-09-14")
    expect(formatDay(monday.endExclusive)).toBe("2026-09-21")

    const sunday = weekRange(d(2026, 9, 20)) // 周日
    expect(formatDay(sunday.start)).toBe("2026-09-14")
    expect(formatDay(sunday.endExclusive)).toBe("2026-09-21")

    const midweek = weekRange(d(2026, 9, 17)) // 周四
    expect(formatDay(midweek.start)).toBe("2026-09-14")
  })

  it("crosses month edges", () => {
    const r = weekRange(d(2026, 9, 30))
    expect(formatDay(r.start)).toBe("2026-09-28")
    expect(formatDay(r.endExclusive)).toBe("2026-10-05")
  })
})

describe("monthRange", () => {
  it("anchors to the first day and next month's first day", () => {
    const r = monthRange(d(2026, 9, 17))
    expect(formatDay(r.start)).toBe("2026-09-01")
    expect(formatDay(r.endExclusive)).toBe("2026-10-01")
  })

  it("handles leap February", () => {
    const r = monthRange(d(2028, 2, 10))
    expect(formatDay(r.start)).toBe("2028-02-01")
    expect(formatDay(r.endExclusive)).toBe("2028-03-01")
  })
})

describe("parseDay", () => {
  it("accepts strict real dates only", () => {
    expect(formatDay(parseDay("2026-02-28")!)).toBe("2026-02-28")
    expect(parseDay("2026-02-30")).toBeNull()
    expect(parseDay("2026-13-01")).toBeNull()
    expect(parseDay("abc")).toBeNull()
    expect(parseDay("2026-2-3")).toBeNull()
    expect(parseDay("")).toBeNull()
    expect(parseDay(null)).toBeNull()
  })
})

describe("parseCustomRange", () => {
  it("returns inclusive range as [start, end+1)", () => {
    const r = parseCustomRange("2026-09-14", "2026-09-20")
    expect(isRangeError(r)).toBe(false)
    if (isRangeError(r)) return
    expect(formatDay(r.start)).toBe("2026-09-14")
    expect(formatDay(r.endExclusive)).toBe("2026-09-21")
  })

  it("rejects missing, malformed and inverted input", () => {
    expect(isRangeError(parseCustomRange(undefined, undefined))).toBe(true)
    expect(isRangeError(parseCustomRange("2026-09-01", undefined))).toBe(true)
    expect(isRangeError(parseCustomRange("abc", "2026-09-01"))).toBe(true)
    expect(isRangeError(parseCustomRange("2026-02-30", "2026-03-01"))).toBe(true)
    const inverted = parseCustomRange("2026-09-20", "2026-09-14")
    expect(isRangeError(inverted)).toBe(true)
    if (isRangeError(inverted)) expect(inverted.error).toContain("不能晚于")
  })

  it("enforces the 366-day span boundary", () => {
    const ok = parseCustomRange("2026-01-01", "2027-01-01") // 366 天（含首尾）
    expect(isRangeError(ok)).toBe(false)
    const tooLong = parseCustomRange("2026-01-01", "2027-01-02") // 367 天
    expect(isRangeError(tooLong)).toBe(true)
  })
})

describe("resolveRange week/month", () => {
  const today = d(2026, 9, 17) // 周四

  it("defaults to the current week and disables the next period", () => {
    const r = resolveRange({}, today)
    expect(r.mode).toBe("week")
    expect(r.startDay).toBe("2026-09-14")
    expect(r.endDay).toBe("2026-09-20")
    expect(r.label).toBe("2026-09-14 ~ 2026-09-20")
    expect(r.nextDisabled).toBe(true)
    expect(q(r.prevHref).get("mode")).toBe("week")
    expect(q(r.prevHref).get("date")).toBe("2026-09-07")
    expect(q(r.nextHref).get("date")).toBe("2026-09-21")
  })

  it("enables the next period for a past week", () => {
    const r = resolveRange({ mode: "week", date: "2026-09-07" }, today)
    expect(r.startDay).toBe("2026-09-07")
    expect(r.endDay).toBe("2026-09-13")
    expect(r.nextDisabled).toBe(false)
    expect(q(r.prevHref).get("date")).toBe("2026-08-31")
    expect(q(r.nextHref).get("date")).toBe("2026-09-14")
  })

  it("clamps future anchors to today", () => {
    const r = resolveRange({ mode: "week", date: "2027-01-01" }, today)
    expect(r.startDay).toBe("2026-09-14")
    expect(r.weekDay).toBe("2026-09-17")
  })

  it("ignores invalid mode and date", () => {
    const r = resolveRange({ mode: "bogus", date: "abc" }, today)
    expect(r.mode).toBe("week")
    expect(r.startDay).toBe("2026-09-14")
  })

  it("steps months across year boundaries", () => {
    const dec = resolveRange({ mode: "month", mdate: "2026-12-10" }, d(2026, 12, 20))
    expect(dec.startDay).toBe("2026-12-01")
    expect(dec.endDay).toBe("2026-12-31")
    expect(q(dec.prevHref).get("mdate")).toBe("2026-11-01")
    expect(q(dec.nextHref).get("mdate")).toBe("2027-01-01")

    const jan = resolveRange({ mode: "month", mdate: "2026-01-15" }, d(2026, 1, 20))
    expect(q(jan.prevHref).get("mdate")).toBe("2025-12-01")
    expect(q(jan.nextHref).get("mdate")).toBe("2026-02-01")
    expect(jan.nextDisabled).toBe(true)
  })

  it("allows stepping to a past month", () => {
    const r = resolveRange({ mode: "month", mdate: "2026-08-15" }, today)
    expect(r.startDay).toBe("2026-08-01")
    expect(r.endDay).toBe("2026-08-31")
    expect(r.nextDisabled).toBe(false)
  })
})

describe("resolveRange custom", () => {
  const today = d(2026, 9, 17)

  it("resolves an explicit range", () => {
    const r = resolveRange({ mode: "custom", start: "2026-09-01", end: "2026-09-10" }, today)
    expect(r.mode).toBe("custom")
    expect(r.startDay).toBe("2026-09-01")
    expect(r.endDay).toBe("2026-09-10")
    expect(r.prevHref).toBeNull()
    expect(r.nextHref).toBeNull()
    expect(r.error).toBeUndefined()
  })

  it("falls back to the current week with an error for invalid input", () => {
    for (const sp of [
      { mode: "custom" },
      { mode: "custom", start: "2026-02-30", end: "2026-03-01" },
      { mode: "custom", start: "2026-09-20", end: "2026-09-01" },
      { mode: "custom", start: "2026-01-01", end: "2027-01-02" },
    ]) {
      const r = resolveRange(sp, today)
      expect(r.mode).toBe("custom")
      expect(r.error).toBeTruthy()
      expect(r.startDay).toBe("2026-09-14")
      expect(r.endDay).toBe("2026-09-20")
    }
  })
})

describe("per-tab remembered state", () => {
  const today = d(2026, 9, 17)

  it("month -> week defaults to today's week, not the month's first-day week", () => {
    const r = resolveRange({ mode: "month", mdate: "2026-08-15" }, today)
    expect(q(r.tabHrefs.week).get("date")).toBe("2026-09-17")
    expect(q(r.tabHrefs.week).get("date")).not.toBe("2026-08-01")
  })

  it("keeps each tab's own dates across switches", () => {
    const r = resolveRange(
      { mode: "month", mdate: "2026-08-15", date: "2026-09-07", start: "2026-01-01", end: "2026-01-31" },
      today,
    )
    // 周/月/自定义各自记忆互不覆盖
    expect(q(r.tabHrefs.week).get("date")).toBe("2026-09-07")
    expect(q(r.tabHrefs.week).get("mdate")).toBe("2026-08-15")
    expect(q(r.tabHrefs.month).get("mdate")).toBe("2026-08-15")
    expect(q(r.tabHrefs.month).get("date")).toBe("2026-09-07")
    expect(q(r.tabHrefs.custom).get("start")).toBe("2026-01-01")
    expect(q(r.tabHrefs.custom).get("end")).toBe("2026-01-31")
    expect(r.weekDay).toBe("2026-09-07")
    expect(r.monthDay).toBe("2026-08-15")
  })

  it("week prev/next shift only the week anchor and keep other tabs' state", () => {
    const r = resolveRange(
      { mode: "week", date: "2026-09-07", mdate: "2026-08-15", start: "2026-01-01", end: "2026-01-31" },
      today,
    )
    expect(q(r.prevHref).get("date")).toBe("2026-08-31")
    expect(q(r.prevHref).get("mdate")).toBe("2026-08-15")
    expect(q(r.prevHref).get("start")).toBe("2026-01-01")
    expect(q(r.nextHref).get("date")).toBe("2026-09-14")
    expect(q(r.nextHref).get("end")).toBe("2026-01-31")
  })

  it("prefills the custom tab from the current view when it has no history", () => {
    const r = resolveRange({ mode: "week", date: "2026-09-07" }, today)
    expect(q(r.tabHrefs.custom).get("start")).toBe("2026-09-07")
    expect(q(r.tabHrefs.custom).get("end")).toBe("2026-09-13")

    const m = resolveRange({ mode: "month", mdate: "2026-08-15" }, today)
    expect(q(m.tabHrefs.custom).get("start")).toBe("2026-08-01")
    expect(q(m.tabHrefs.custom).get("end")).toBe("2026-08-31")
  })

  it("custom mode keeps its displayed range in tab hrefs", () => {
    const r = resolveRange({ mode: "custom", start: "2026-05-01", end: "2026-05-20" }, today)
    expect(q(r.tabHrefs.custom).get("start")).toBe("2026-05-01")
    expect(q(r.tabHrefs.custom).get("end")).toBe("2026-05-20")
    // 周/月 Tab 记忆仍随链接携带
    expect(q(r.tabHrefs.week).get("date")).toBe("2026-09-17")
    expect(q(r.tabHrefs.month).get("mdate")).toBe("2026-09-17")
  })
})

describe("resolvePushPeriod", () => {
  it("previous on a Sunday-night trigger is the week before the trigger's week", () => {
    const sunday = d(2026, 9, 20, 23, 0) // 周日 23:00
    const current = resolvePushPeriod(sunday, "current")
    expect(formatDay(current.start)).toBe("2026-09-14")
    expect(formatDay(current.endExclusive)).toBe("2026-09-21")

    const previous = resolvePushPeriod(sunday, "previous")
    expect(formatDay(previous.start)).toBe("2026-09-07")
    expect(formatDay(previous.endExclusive)).toBe("2026-09-14")
  })

  it("previous on a Monday-morning trigger is the just-ended week", () => {
    const monday = d(2026, 9, 21, 8, 0)
    const previous = resolvePushPeriod(monday, "previous")
    expect(formatDay(previous.start)).toBe("2026-09-14")
    expect(formatDay(previous.endExclusive)).toBe("2026-09-21")
  })
})

describe("date helpers", () => {
  it("adds days and months", () => {
    expect(formatDay(addDays(d(2026, 9, 30), 1))).toBe("2026-10-01")
    expect(formatDay(addDays(d(2026, 10, 1), -1))).toBe("2026-09-30")
    expect(formatDay(addMonths(d(2026, 1, 1), -1))).toBe("2025-12-01")
    expect(formatDay(addMonths(d(2026, 12, 1), 1))).toBe("2027-01-01")
  })
})
