import { describe, it, expect } from "vitest"
import { reviewScopeKind, formatReviewScope } from "./review-scope"

describe("reviewScopeKind", () => {
  it("treats a record with both from and to as a range", () => {
    expect(
      reviewScopeKind({
        fromRef: "a000000000000000000000000000000000000000",
        toRef: "b000000000000000000000000000000000000000",
        commitSha: null,
      }),
    ).toBe("range")
  })

  it("treats a record with only commitSha as a single commit", () => {
    expect(
      reviewScopeKind({
        fromRef: null,
        toRef: null,
        commitSha: "c000000000000000000000000000000000000000",
      }),
    ).toBe("commit")
  })

  it("treats a legacy manual_commit record (fromRef set, toRef empty) as a single commit", () => {
    // 存量记录实际按单提交审核，不能因为 fromRef 有值就显示成区间
    expect(
      reviewScopeKind({
        fromRef: "b000000000000000000000000000000000000000",
        toRef: null,
        commitSha: "c000000000000000000000000000000000000000",
      }),
    ).toBe("commit")
  })

  it("returns none when nothing is set", () => {
    expect(reviewScopeKind({ fromRef: null, toRef: null, commitSha: null })).toBe("none")
  })
})

describe("formatReviewScope", () => {
  it("formats a range as from -> to", () => {
    expect(
      formatReviewScope({
        fromRef: "abcdef1234567890",
        toRef: "1234567890abcdef",
        commitSha: null,
      }),
    ).toBe("abcdef1234567890 → 1234567890abcdef")
  })

  it("shortens both ends when short=true", () => {
    expect(
      formatReviewScope(
        {
          fromRef: "abcdef1234567890",
          toRef: "1234567890abcdef",
          commitSha: null,
        },
        true,
      ),
    ).toBe("abcdef1 → 1234567")
  })

  it("formats a single commit without a start point", () => {
    expect(
      formatReviewScope({
        fromRef: null,
        toRef: null,
        commitSha: "c000000000000000000000000000000000000000",
      }),
    ).toBe("c000000000000000000000000000000000000000")
  })

  it("uses baseFn for the range start (keeps the 新分支首推 wording)", () => {
    const baseFn = (ref: string | null) => (ref === "0".repeat(40) ? "新分支首推" : (ref ?? "-"))
    expect(
      formatReviewScope(
        {
          fromRef: "0".repeat(40),
          toRef: "b000000000000000000000000000000000000000",
          commitSha: null,
        },
        true,
        baseFn,
      ),
    ).toBe("新分支首推 → b000000")
  })

  it("returns - when there is no scope", () => {
    expect(formatReviewScope({ fromRef: null, toRef: null, commitSha: null })).toBe("-")
  })
})
