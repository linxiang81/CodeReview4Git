import { describe, it, expect } from "vitest"
import {
  aggregateComments,
  formatCategoryCounts,
  formatSeverityCounts,
  parseCountsJson,
} from "./ocr-stats"

describe("aggregateComments", () => {
  it("aggregates severity and category counts", () => {
    const comments = [
      { severity: "high", category: "bug" },
      { severity: "high", category: "security" },
      { severity: "medium", category: "bug" },
      { severity: "low", category: "maintainability" },
    ]
    expect(aggregateComments(comments)).toEqual({
      severity: { high: 2, medium: 1, low: 1 },
      category: { bug: 2, security: 1, maintainability: 1 },
    })
  })

  it("counts unknown values as-is and trims/case-normalizes", () => {
    const comments = [
      { severity: "High", category: " Bug " },
      { severity: "Critical", category: "style" },
    ]
    expect(aggregateComments(comments)).toEqual({
      severity: { high: 1, critical: 1 },
      category: { bug: 1, style: 1 },
    })
  })

  it("tolerates empty arrays and missing fields", () => {
    expect(aggregateComments([])).toEqual({ severity: {}, category: {} })
    expect(aggregateComments([{ severity: "high" }, { category: "bug" }, {}])).toEqual({
      severity: { high: 1 },
      category: { bug: 1 },
    })
  })

  it("tolerates non-array and non-object input", () => {
    expect(aggregateComments(undefined)).toEqual({ severity: {}, category: {} })
    expect(aggregateComments(null)).toEqual({ severity: {}, category: {} })
    expect(aggregateComments("nope")).toEqual({ severity: {}, category: {} })
    expect(aggregateComments([null, 42, "x"])).toEqual({ severity: {}, category: {} })
  })
})

describe("parseCountsJson", () => {
  it("parses valid JSON with positive numbers", () => {
    expect(parseCountsJson('{"high":2,"low":1}')).toEqual({ high: 2, low: 1 })
  })

  it("drops zero and negative entries", () => {
    expect(parseCountsJson('{"high":2,"low":0,"mid":-1}')).toEqual({ high: 2 })
  })

  it("returns null for null/empty/invalid/empty-object input", () => {
    expect(parseCountsJson(null)).toBeNull()
    expect(parseCountsJson(undefined)).toBeNull()
    expect(parseCountsJson("")).toBeNull()
    expect(parseCountsJson("not json")).toBeNull()
    expect(parseCountsJson("{}")).toBeNull()
    expect(parseCountsJson("[1,2]")).toBeNull()
  })
})

describe("formatSeverityCounts", () => {
  it("orders 危急/高/中/低 and skips zero entries", () => {
    expect(formatSeverityCounts({ low: 1, high: 2, medium: 0, critical: 3 })).toBe(
      "危急 3 / 高 2 / 低 1",
    )
  })

  it("appends unknown keys and returns null when empty", () => {
    expect(formatSeverityCounts({ unknown: 3 })).toBe("unknown 3")
    expect(formatSeverityCounts({})).toBeNull()
    expect(formatSeverityCounts(null)).toBeNull()
  })
})

describe("formatCategoryCounts", () => {
  it("sorts by priority with Chinese labels regardless of count", () => {
    expect(formatCategoryCounts({ bug: 2, security: 3, style: 2 })).toBe(
      "安全 3, 缺陷 2, 风格 2",
    )
    expect(formatCategoryCounts({ style: 5, bug: 1 })).toBe("缺陷 1, 风格 5")
    expect(formatCategoryCounts({ other: 1, documentation: 2, performance: 3 })).toBe(
      "性能 3, 文档 2, 其他 1",
    )
  })

  it("keeps unknown keys as-is after known ones and returns null when empty", () => {
    expect(formatCategoryCounts({ weird: 1, bug: 2 })).toBe("缺陷 2, weird 1")
    expect(formatCategoryCounts({ weird: 1 })).toBe("weird 1")
    expect(formatCategoryCounts({})).toBeNull()
    expect(formatCategoryCounts(null)).toBeNull()
  })
})

describe("formatSeverityCounts markdown 模式", () => {
  it("adds icons and bolds critical", () => {
    expect(
      formatSeverityCounts({ critical: 1, high: 2, medium: 0, low: 3 }, { markdown: true }),
    ).toBe("**🔴 危急 1** / 🟠 高 2 / 🔵 低 3")
  })

  it("falls back to neutral icon for unknown keys", () => {
    expect(formatSeverityCounts({ weird: 2 }, { markdown: true })).toBe("⚪ weird 2")
  })

  it("returns null for null/empty input", () => {
    expect(formatSeverityCounts(null, { markdown: true })).toBeNull()
    expect(formatSeverityCounts({}, { markdown: true })).toBeNull()
  })
})

describe("formatCategoryCounts markdown 模式", () => {
  it("adds icons without bolding", () => {
    expect(
      formatCategoryCounts({ security: 1, bug: 2, other: 1 }, { markdown: true }),
    ).toBe("🔐 安全 1, 🐞 缺陷 2, 📦 其他 1")
  })

  it("falls back to neutral icon for unknown keys", () => {
    expect(formatCategoryCounts({ weird: 1 }, { markdown: true })).toBe("⚪ weird 1")
  })

  it("returns null for null/empty input", () => {
    expect(formatCategoryCounts(null, { markdown: true })).toBeNull()
    expect(formatCategoryCounts({}, { markdown: true })).toBeNull()
  })
})
