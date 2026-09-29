import { describe, it, expect } from "vitest"
import {
  commitDisplayParts,
  parseCommitLogEntries,
  parseCommitLogSnapshot,
  type CommitEntry,
} from "./commit-log"

const e = (sha: string, message: string): CommitEntry => ({ sha, message })

describe("parseCommitLogSnapshot", () => {
  it("returns null for null, empty or whitespace-only input", () => {
    expect(parseCommitLogSnapshot(null)).toBeNull()
    expect(parseCommitLogSnapshot(undefined)).toBeNull()
    expect(parseCommitLogSnapshot("")).toBeNull()
    expect(parseCommitLogSnapshot("   ")).toBeNull()
  })

  it("returns null for invalid JSON", () => {
    expect(parseCommitLogSnapshot("{not json")).toBeNull()
    expect(parseCommitLogSnapshot("123")).toBeNull()
    expect(parseCommitLogSnapshot("[1,2]")).toBeNull()
  })

  it("returns null when required fields are missing or malformed", () => {
    expect(parseCommitLogSnapshot("{}")).toBeNull()
    expect(parseCommitLogSnapshot(JSON.stringify({ total: 3 }))).toBeNull()
    expect(parseCommitLogSnapshot(JSON.stringify({ newest: ["a"] }))).toBeNull()
    expect(parseCommitLogSnapshot(JSON.stringify({ total: "3", newest: ["a"] }))).toBeNull()
    expect(parseCommitLogSnapshot(JSON.stringify({ total: 3, newest: "a" }))).toBeNull()
    expect(parseCommitLogSnapshot(JSON.stringify({ total: 3, newest: [] }))).toBeNull()
    expect(parseCommitLogSnapshot(JSON.stringify({ total: 3, newest: [1, null] }))).toBeNull()
    expect(
      parseCommitLogSnapshot(JSON.stringify({ total: 3, newest: [{ sha: 5, message: "x" }] })),
    ).toBeNull()
    expect(
      parseCommitLogSnapshot(JSON.stringify({ total: 3, newest: [{ sha: "abc" }] })),
    ).toBeNull()
  })

  it("returns null for non-positive or non-finite total", () => {
    expect(parseCommitLogSnapshot(JSON.stringify({ total: 0, newest: ["a"] }))).toBeNull()
    expect(parseCommitLogSnapshot(JSON.stringify({ total: -2, newest: ["a"] }))).toBeNull()
    expect(parseCommitLogSnapshot(JSON.stringify({ total: "x", newest: ["a"] }))).toBeNull()
  })

  it("parses a valid snapshot with entries", () => {
    expect(
      parseCommitLogSnapshot(
        JSON.stringify({
          total: 6,
          newest: [e("aaa1111", "a"), e("bbb2222", "b")],
          oldest: e("zzz9999", "z"),
        }),
      ),
    ).toEqual({
      total: 6,
      newest: [e("aaa1111", "a"), e("bbb2222", "b")],
      oldest: e("zzz9999", "z"),
    })
  })

  it("keeps empty-message entries (renders as -)", () => {
    expect(
      parseCommitLogSnapshot(
        JSON.stringify({ total: 1, newest: [e("abc1234", "")], oldest: null }),
      ),
    ).toEqual({ total: 1, newest: [e("abc1234", "")], oldest: null })
  })

  it("drops malformed entries and treats malformed oldest as null", () => {
    expect(
      parseCommitLogSnapshot(
        JSON.stringify({
          total: 3,
          newest: ["a", e("bbb2222", "b"), null, 7],
          oldest: 7,
        }),
      ),
    ).toEqual({ total: 3, newest: [e("bbb2222", "b")], oldest: null })
  })

  it("drops entries when no valid newest entry remains", () => {
    expect(
      parseCommitLogSnapshot(JSON.stringify({ total: 3, newest: ["a", null], oldest: null })),
    ).toBeNull()
  })

  it("floors fractional total defensively", () => {
    expect(
      parseCommitLogSnapshot(
        JSON.stringify({ total: 2.9, newest: [e("aaa1111", "a")], oldest: null }),
      ),
    ).toEqual({ total: 2, newest: [e("aaa1111", "a")], oldest: null })
  })
})

describe("parseCommitLogEntries", () => {
  it("parses sha and first non-empty line of each commit from %H%x1e%B%x1f output", () => {
    const raw =
      "aaa1111\x1efix: 登录超时\n\n正文A\x1fbbb2222\x1efeat: 新增导出\x1fccc3333\x1echore: 依赖升级\x1f"
    expect(parseCommitLogEntries(raw)).toEqual([
      e("aaa1111", "fix: 登录超时"),
      e("bbb2222", "feat: 新增导出"),
      e("ccc3333", "chore: 依赖升级"),
    ])
  })

  it("parses single-commit output without a record separator", () => {
    expect(parseCommitLogEntries("aaa1111\x1efix: a")).toEqual([e("aaa1111", "fix: a")])
  })

  it("keeps entries with empty messages (renders as -)", () => {
    expect(parseCommitLogEntries("aaa1111\x1e\x1fbbb2222\x1e\n \n\x1f")).toEqual([
      e("aaa1111", ""),
      e("bbb2222", ""),
    ])
  })

  it("discards chunks missing the field separator", () => {
    expect(parseCommitLogEntries("no-separator\x1faaa1111\x1efix: a")).toEqual([
      e("aaa1111", "fix: a"),
    ])
  })

  it("keeps sha when \\x1e appears inside the message (pathological)", () => {
    expect(parseCommitLogEntries("aaa1111\x1emsg with\x1einside")).toEqual([
      e("aaa1111", "msg with\x1einside"),
    ])
  })

  it("takes the first non-empty line of a multi-line %B body", () => {
    const raw = "aaa1111\x1e\n\n  fix: trim 前导空行  \n\n正文第一段\x1fbbb2222\x1efeat: x\nbody\x1f"
    expect(parseCommitLogEntries(raw)).toEqual([
      e("aaa1111", "fix: trim 前导空行"),
      e("bbb2222", "feat: x"),
    ])
  })

  it("truncates over-long first lines to 200 characters plus ellipsis", () => {
    const raw = `aaa1111\x1e${"x".repeat(300)}\nbody\x1f`
    expect(parseCommitLogEntries(raw)).toEqual([e("aaa1111", `${"x".repeat(200)}…`)])
  })

  it("returns an empty array for empty input", () => {
    expect(parseCommitLogEntries("")).toEqual([])
    expect(parseCommitLogEntries("\x1f\x1f")).toEqual([])
  })
})

describe("commitDisplayParts", () => {
  const entries = (n: number, prefix = "m"): CommitEntry[] =>
    Array.from({ length: n }, (_, i) => e(`${i}aaaaaaa`, `${prefix}${i}`))

  it("lists everything without omission when total <= 5", () => {
    expect(commitDisplayParts({ total: 1, newest: entries(1), oldest: null })).toEqual({
      head: entries(1),
      omitted: 0,
      tail: null,
    })
    expect(commitDisplayParts({ total: 3, newest: entries(3), oldest: null })).toEqual({
      head: entries(3),
      omitted: 0,
      tail: null,
    })
    expect(commitDisplayParts({ total: 5, newest: entries(5), oldest: null })).toEqual({
      head: entries(5),
      omitted: 0,
      tail: null,
    })
  })

  it("shows 4 newest, omission line and the oldest when total = 6", () => {
    const oldest = e("9aaaaaaa", "oldest")
    expect(commitDisplayParts({ total: 6, newest: entries(5), oldest })).toEqual({
      head: entries(4),
      omitted: 1,
      tail: oldest,
    })
  })

  it("omits total - 5 commits for larger totals", () => {
    const oldest = e("9aaaaaaa", "oldest")
    expect(commitDisplayParts({ total: 30, newest: entries(5), oldest })).toEqual({
      head: entries(4),
      omitted: 25,
      tail: oldest,
    })
  })

  it("trims a defensively over-long newest array", () => {
    expect(commitDisplayParts({ total: 4, newest: entries(8), oldest: null })).toEqual({
      head: entries(5),
      omitted: 0,
      tail: null,
    })
    const oldest = e("9aaaaaaa", "oldest")
    expect(commitDisplayParts({ total: 9, newest: entries(8), oldest })).toEqual({
      head: entries(4),
      omitted: 4,
      tail: oldest,
    })
  })

  it("falls back to listing newest with an omission count when oldest is missing (defensive)", () => {
    expect(commitDisplayParts({ total: 6, newest: entries(5), oldest: null })).toEqual({
      head: entries(5),
      omitted: 1,
      tail: null,
    })
    expect(commitDisplayParts({ total: 20, newest: entries(3), oldest: null })).toEqual({
      head: entries(3),
      omitted: 17,
      tail: null,
    })
  })

  it("keeps an empty-message oldest as the tail (renders as -)", () => {
    const oldest = e("9aaaaaaa", "")
    expect(commitDisplayParts({ total: 7, newest: entries(5), oldest })).toEqual({
      head: entries(4),
      omitted: 2,
      tail: oldest,
    })
  })
})
