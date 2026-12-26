import { describe, it, expect } from "vitest"
import {
  isReportUsableStatus,
  REVIEW_STATUSES,
  REVIEW_STATUS_LABEL,
  REVIEW_STATUS_LIST_LABEL,
} from "@/lib/review-status"

describe("review-status", () => {
  it("labels cover every schema status exactly once", () => {
    expect(Object.keys(REVIEW_STATUS_LABEL).sort()).toEqual([...REVIEW_STATUSES].sort())
    expect(Object.keys(REVIEW_STATUS_LIST_LABEL).sort()).toEqual([...REVIEW_STATUSES].sort())
  })

  it("uses 部分完成 by default and 部分 only in list badges", () => {
    expect(REVIEW_STATUS_LABEL.partial).toBe("部分完成")
    expect(REVIEW_STATUS_LIST_LABEL.partial).toBe("部分")
  })

  it("treats success and partial as report-usable statuses", () => {
    expect(REVIEW_STATUSES.filter(isReportUsableStatus).sort()).toEqual(["partial", "success"])
  })
})
