import { describe, expect, it } from "vitest"
import { parseReviewId } from "@/lib/review-id"

describe("parseReviewId", () => {
  it("接受正整数并规范化前导零", () => {
    expect(parseReviewId("162")).toBe(162)
    expect(parseReviewId("0162")).toBe(162)
  })

  it("拒绝非法编号", () => {
    expect(parseReviewId("")).toBeNull()
    expect(parseReviewId("0")).toBeNull()
    expect(parseReviewId("-1")).toBeNull()
    expect(parseReviewId("1.5")).toBeNull()
    expect(parseReviewId("abc")).toBeNull()
    expect(parseReviewId(" 1 ")).toBeNull()
    expect(parseReviewId("9007199254740992")).toBeNull()
  })
})
