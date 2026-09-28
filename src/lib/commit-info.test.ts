import { describe, it, expect } from "vitest"
import { commitLine, firstNonEmptyLine, parseGitShowOutput } from "./commit-info"

describe("firstNonEmptyLine", () => {
  it("returns the first non-empty line of a multi-line message", () => {
    expect(firstNonEmptyLine("fix: 修复登录超时\n\n正文第一段\n正文第二段\n")).toBe("fix: 修复登录超时")
  })

  it("skips leading empty lines and trims surrounding whitespace", () => {
    expect(firstNonEmptyLine("\n\n  \n  fix: x  \nbody")).toBe("fix: x")
  })

  it("normalizes CRLF and lone CR line endings", () => {
    expect(firstNonEmptyLine("fix: x\r\n\r\nbody\r\n")).toBe("fix: x")
    expect(firstNonEmptyLine("fix: x\rbody")).toBe("fix: x")
  })

  it("returns empty string for blank-only or empty input", () => {
    expect(firstNonEmptyLine("")).toBe("")
    expect(firstNonEmptyLine("\n \n\t\n\r\n")).toBe("")
  })

  it("truncates over-long lines to cap characters plus ellipsis", () => {
    expect(firstNonEmptyLine("x".repeat(300))).toBe(`${"x".repeat(200)}…`)
    expect(firstNonEmptyLine("y".repeat(200))).toBe("y".repeat(200))
    expect(firstNonEmptyLine("z".repeat(201))).toBe(`${"z".repeat(200)}…`)
  })

  it("supports a custom cap", () => {
    expect(firstNonEmptyLine("abcdef", 3)).toBe("abc…")
    expect(firstNonEmptyLine("abc", 3)).toBe("abc")
  })
})

describe("parseGitShowOutput", () => {
  it("parses message first line and committer from %B/%an/%ae/%cn/%ce output", () => {
    const out = "fix: 修复登录超时\n\n很长的正文\n\x1f张三\x1fzhang@x\x1f李四\x1fli@x"
    expect(parseGitShowOutput(out)).toEqual({ message: "fix: 修复登录超时", committerName: "李四" })
  })

  it("falls back to author name when committer is empty", () => {
    const out = "fix: x\x1f作者甲\x1fa@x\x1f\x1f"
    expect(parseGitShowOutput(out)).toEqual({ message: "fix: x", committerName: "作者甲" })
  })

  it("returns null when both committer and author are empty", () => {
    const out = "fix: x\x1f\x1fa@x\x1f\x1f"
    expect(parseGitShowOutput(out)).toEqual({ message: "fix: x", committerName: null })
  })

  it("returns null for empty output or fewer than five fields", () => {
    expect(parseGitShowOutput("")).toBeNull()
    expect(parseGitShowOutput("only\x1fthree\x1ffields")).toBeNull()
  })

  it("takes only the first five fields when the message contains \\x1f (pathological)", () => {
    const out = "msg\x1fP1\x1fP2\x1fP3\x1fP4\x1f真实an\x1fae\x1fcn\x1fce"
    expect(parseGitShowOutput(out)).toEqual({ message: "msg", committerName: "P3" })
  })

  it("yields empty message for an empty commit body but keeps committer", () => {
    const out = "\n\n\x1f张三\x1fz@x\x1f李四\x1fl@x"
    expect(parseGitShowOutput(out)).toEqual({ message: "", committerName: "李四" })
  })
})

describe("commitLine", () => {
  it("renders committer and message joined by dash", () => {
    expect(commitLine("张三", "fix: 修复登录超时")).toBe("张三 - fix: 修复登录超时")
  })

  it("omits the dash when the committer is missing", () => {
    expect(commitLine(null, "fix: x")).toBe("fix: x")
    expect(commitLine("", "fix: x")).toBe("fix: x")
  })

  it("omits the dash when the message is missing", () => {
    expect(commitLine("张三", null)).toBe("张三")
    expect(commitLine("张三", "")).toBe("张三")
  })

  it("renders dash when both parts are missing", () => {
    expect(commitLine(null, null)).toBe("-")
    expect(commitLine("", "")).toBe("-")
  })
})
