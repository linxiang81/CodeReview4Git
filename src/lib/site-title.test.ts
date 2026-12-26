import { describe, expect, it } from "vitest"
import { DEFAULT_SITE_TITLE, formatReviewTitle, resolveSiteTitle } from "@/lib/site-title"

describe("site-title", () => {
  it("空白或缺失回退默认标题", () => {
    expect(resolveSiteTitle(null)).toBe(DEFAULT_SITE_TITLE)
    expect(resolveSiteTitle(undefined)).toBe(DEFAULT_SITE_TITLE)
    expect(resolveSiteTitle("")).toBe(DEFAULT_SITE_TITLE)
    expect(resolveSiteTitle("   ")).toBe(DEFAULT_SITE_TITLE)
  })

  it("保留自定义标题并去除首尾空白", () => {
    expect(resolveSiteTitle("Review")).toBe("Review")
    expect(resolveSiteTitle("  Review  ")).toBe("Review")
  })

  it("审核详情标题格式为 #编号·站点名称", () => {
    expect(formatReviewTitle(162, DEFAULT_SITE_TITLE)).toBe("#162·CodeReview4Git")
    expect(formatReviewTitle(162, "Review")).toBe("#162·Review")
  })
})
