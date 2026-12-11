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

  it("accepts a 64-character SHA (SHA-256 repository)", () => {
    const sha = "a".repeat(64)
    const parsed = manualReviewSchema.safeParse({
      mode: "commit",
      toCommit: sha,
    })
    expect(parsed.success).toBe(true)
    if (parsed.success && parsed.data.mode === "commit") {
      expect(parsed.data.toCommit).toBe(sha)
    }
  })

  it("rejects an all-zero commit SHA (新分支首推 sentinel)", () => {
    const parsed = manualReviewSchema.safeParse({
      mode: "commit",
      toCommit: "0".repeat(40),
    })
    expect(parsed.success).toBe(false)
  })

  it("rejects an all-zero start commit SHA", () => {
    const parsed = manualReviewSchema.safeParse({
      mode: "commit",
      fromCommit: "000000",
      toCommit: "a659b9f",
    })
    expect(parsed.success).toBe(false)
  })

  it("rejects a start commit equal to the target commit (case-insensitive)", () => {
    const parsed = manualReviewSchema.safeParse({
      mode: "commit",
      fromCommit: "A659B9F",
      toCommit: "a659b9f",
    })
    expect(parsed.success).toBe(false)
  })

  it("rejects branch names that could confuse the CLI argument parser", () => {
    for (const bad of ["-rf", "--from", "a b", "a..b", "a~b", "a^b", "a:b", "a?b", "a*b", "a[b", "a\\b"]) {
      const parsed = manualReviewSchema.safeParse({
        mode: "branch",
        fromBranch: bad,
        toBranch: "main",
      })
      expect(parsed.success, `should reject branch name: ${bad}`).toBe(false)
    }
  })

  it("rejects branch names with leading or trailing slashes", () => {
    for (const bad of ["/main", "main/"]) {
      const parsed = manualReviewSchema.safeParse({
        mode: "branch",
        fromBranch: bad,
        toBranch: "main",
      })
      expect(parsed.success, `should reject branch name: ${bad}`).toBe(false)
    }
  })

  it("rejects a null start commit with a clear type error", () => {
    const parsed = manualReviewSchema.safeParse({
      mode: "commit",
      fromCommit: null,
      toCommit: "a659b9f",
    })
    expect(parsed.success).toBe(false)
  })

  it("rejects a non-string start commit", () => {
    const parsed = manualReviewSchema.safeParse({
      mode: "commit",
      fromCommit: 123,
      toCommit: "a659b9f",
    })
    expect(parsed.success).toBe(false)
  })

  it("accepts ordinary branch names", () => {
    const parsed = manualReviewSchema.safeParse({
      mode: "branch",
      fromBranch: "main",
      toBranch: "feature/awesome-thing_1.0",
    })
    expect(parsed.success).toBe(true)
  })
})
