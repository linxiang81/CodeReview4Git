import { describe, it, expect } from "vitest"
import {
  isReportUsableStatus,
  REVIEW_STATUSES,
  REVIEW_STATUS_LABEL,
} from "@/lib/review-status"

describe("review-status", () => {
  it("labels cover every schema status exactly once", () => {
    expect(Object.keys(REVIEW_STATUS_LABEL).sort()).toEqual([...REVIEW_STATUSES].sort())
  })

  it("treats success and partial as report-usable statuses", () => {
    expect(REVIEW_STATUSES.filter(isReportUsableStatus).sort()).toEqual(["partial", "success"])
  })
})
