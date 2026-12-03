import { describe, it, expect } from "vitest"
import { countLines, existingLineStart, splitCodeLines } from "./code-block"

describe("countLines", () => {
  it("counts lines", () => {
    expect(countLines("a\nb\nc")).toBe(3)
    expect(countLines("only")).toBe(1)
    expect(countLines("a\n")).toBe(2)
  })

  it("renders and counts mixed line endings, preserving the final empty line", () => {
    const code = "a\r\nb\rc\n"
    expect(splitCodeLines(code)).toEqual(["a", "b", "c", ""])
    expect(countLines(code)).toBe(4)
    expect(existingLineStart(code, 5, 8)).toBe(5)
  })
})

describe("existingLineStart", () => {
  it("returns start line when count matches the range", () => {
    const code = "l6\nl7\nl8"
    expect(existingLineStart(code, 6, 8)).toBe(6)
  })

  it("returns null when count does not match the range", () => {
    expect(existingLineStart("a\nb\nc\nd", 6, 8)).toBeNull()
    expect(existingLineStart("a", 6, 8)).toBeNull()
  })

  it("handles single line", () => {
    expect(existingLineStart("a", 6, 6)).toBe(6)
  })

  it("falls back to start line when end line is missing", () => {
    expect(existingLineStart("a", 6, null)).toBe(6)
    expect(existingLineStart("a\nb", 6, null)).toBeNull()
  })

  it("returns null when start line or code is missing", () => {
    expect(existingLineStart("a", null, 6)).toBeNull()
    expect(existingLineStart(null, 6, 6)).toBeNull()
    expect(existingLineStart("", 6, 6)).toBeNull()
  })
})
