import { describe, it, expect } from "vitest"
import { parseReportDetail } from "./report-detail"

describe("parseReportDetail", () => {
  it("returns null for non-object input", () => {
    expect(parseReportDetail(null)).toBeNull()
    expect(parseReportDetail(undefined)).toBeNull()
    expect(parseReportDetail("nope")).toBeNull()
    expect(parseReportDetail([1, 2])).toBeNull()
  })

  it("parses a full report", () => {
    const detail = parseReportDetail({
      status: "complete",
      llm: { provider: "p", model: "m" },
      message: "done",
      summary: {
        files_reviewed: 2,
        comments: 2,
        total_tokens: 100,
        input_tokens: 80,
        output_tokens: 20,
        cache_read_tokens: 10,
        elapsed: "1m",
      },
      tool_calls: { total: 5 },
      comments: [
        {
          path: "b.ts",
          content: "issue b",
          suggestion_code: "fix()",
          existing_code: "bug()",
          start_line: 3,
          end_line: 4,
          category: "bug",
          severity: "high",
        },
        {
          path: "a.py",
          content: "issue a",
          start_line: 10,
          end_line: 12,
          category: "style",
          severity: "low",
        },
        {
          path: "b.ts",
          content: "issue b2",
          start_line: 1,
          category: "security",
          severity: "critical",
        },
      ],
      manifest: {
        execution: { ocr_version: "v1.12.4" },
        elapsed_ms: 60000,
        coverage: {
          selected: [{ path: "b.ts" }, { path: "a.py" }, { path: "c.go" }],
          completed: [{ path: "b.ts" }, { path: "a.py" }],
          reused: [],
          failed: [{ path: "c.go" }],
          waived: [],
        },
      },
    })
    expect(detail).not.toBeNull()
    expect(detail!.meta).toEqual({
      status: "complete",
      model: "m",
      message: "done",
      sessionId: null,
      ocrVersion: "v1.12.4",
    })
    expect(detail!.summary).toEqual({
      filesReviewed: 2,
      comments: 2,
      toolCallsTotal: 5,
      elapsedMs: 60000,
    })
    expect(detail!.tokens).toEqual({
      total: 100,
      input: 80,
      output: 20,
      cacheRead: 10,
      elapsed: "1m",
    })
    expect(detail!.coverage).toEqual({
      selected: 3,
      completed: 2,
      reused: 0,
      failed: 1,
      waived: 0,
      paths: ["b.ts", "a.py", "c.go"],
    })
    expect(detail!.files).toEqual(["b.ts", "a.py", "c.go"])
    expect(detail!.groups.map((g) => g.path)).toEqual(["a.py", "b.ts"])
    expect(detail!.groups[1].comments.map((c) => c.startLine)).toEqual([1, 3])
    expect(detail!.severityCounts).toEqual({ high: 1, low: 1, critical: 1 })
    expect(detail!.categoryCounts).toEqual({ bug: 1, style: 1, security: 1 })
  })

  it("tolerates missing manifest and missing comments", () => {
    const detail = parseReportDetail({ status: "complete", llm: { model: "m" } })
    expect(detail).not.toBeNull()
    expect(detail!.coverage).toBeNull()
    expect(detail!.comments).toEqual([])
    expect(detail!.groups).toEqual([])
    expect(detail!.severityCounts).toBeNull()
    expect(detail!.categoryCounts).toBeNull()
    expect(detail!.files).toEqual([])
    expect(detail!.meta.model).toBe("m")
    expect(detail!.tokens.total).toBeNull()
  })

  it("falls back files to deduped comment paths and drops invalid comments", () => {
    const detail = parseReportDetail({
      comments: [
        { path: "x.js", content: "ok" },
        { path: "x.js", content: "ok2" },
        { path: "", content: "no path" },
        { path: "y.js", content: "" },
        "junk",
      ],
    })
    expect(detail).not.toBeNull()
    expect(detail!.comments).toHaveLength(2)
    expect(detail!.files).toEqual(["x.js"])
    expect(detail!.groups).toEqual([
      { path: "x.js", comments: expect.any(Array) },
    ])
  })

  it("sorts groups by path and comments by start_line with nulls last", () => {
    const detail = parseReportDetail({
      comments: [
        { path: "z.ts", content: "c", start_line: null },
        { path: "z.ts", content: "a", start_line: 5 },
        { path: "a.ts", content: "b", start_line: 2 },
      ],
    })
    expect(detail!.groups.map((g) => g.path)).toEqual(["a.ts", "z.ts"])
    expect(detail!.groups[1].comments.map((c) => c.startLine)).toEqual([5, null])
  })
})
