import { describe, it, expect } from "vitest"
import { manualReviewSchema } from "./manual-review-schema"

describe("manualReviewSchema", () => {
  it("trims whitespace around branch names", () => {
    const parsed = manualReviewSchema.safeParse({
      mode: "branch",
      fromBranch: "  main  ",
      toBranch: "\tfeature/x\n",
    })
    expect(parsed.success).toBe(true)
    if (parsed.success && parsed.data.mode === "branch") {
      expect(parsed.data.fromBranch).toBe("main")
      expect(parsed.data.toBranch).toBe("feature/x")
    }
  })

  it("trims whitespace around commit SHAs copied from a terminal", () => {
    const parsed = manualReviewSchema.safeParse({
      mode: "commit",
      fromCommit: "  872e12d\n",
      toCommit: " a659b9f ",
    })
    expect(parsed.success).toBe(true)
    if (parsed.success && parsed.data.mode === "commit") {
      expect(parsed.data.fromCommit).toBe("872e12d")
      expect(parsed.data.toCommit).toBe("a659b9f")
    }
  })

  it("treats a whitespace-only start commit as not provided", () => {
    const parsed = manualReviewSchema.safeParse({
      mode: "commit",
      fromCommit: "   ",
      toCommit: "a659b9f",
    })
    expect(parsed.success).toBe(true)
    if (parsed.success && parsed.data.mode === "commit") {
      expect(parsed.data.fromCommit).toBeUndefined()
    }
  })

  it("rejects a non-hex commit SHA after trimming", () => {
    const parsed = manualReviewSchema.safeParse({
      mode: "commit",
      fromCommit: "zzz",
      toCommit: "a659b9f",
    })
    expect(parsed.success).toBe(false)
  })

  it("rejects a whitespace-only target commit", () => {
    const parsed = manualReviewSchema.safeParse({
      mode: "commit",
      toCommit: "   ",
    })
    expect(parsed.success).toBe(false)
  })

  it("rejects a branch name that is only whitespace", () => {
    const parsed = manualReviewSchema.safeParse({
      mode: "branch",
      fromBranch: "   ",
      toBranch: "main",
    })
    expect(parsed.success).toBe(false)
  })
})
