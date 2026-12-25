import { describe, it, expect } from "vitest"
import { isPartialOcrReport, isUsableOcrReport, summarizePartialFailure } from "./worker"

/**
 * OCR v1.14.6 改了退出码契约：partial（有文件失败）也以非 0 退出，但报告完整落盘。
 * 站点按 manifest.terminal_state 判定报告是否可用，partial 仍算"报告可用"。
 */
describe("isUsableOcrReport", () => {
  it("accepts a zero exit code regardless of manifest (升级前语义)", () => {
    expect(isUsableOcrReport({ comments: [] }, 0)).toBe(true)
    expect(isUsableOcrReport({ manifest: { terminal_state: "failed" } }, 0)).toBe(true)
  })

  it("accepts complete / partial / skipped reports on a non-zero exit code", () => {
    for (const state of ["complete", "partial", "skipped"]) {
      expect(isUsableOcrReport({ manifest: { terminal_state: state } }, 1)).toBe(true)
    }
  })

  it("rejects a failed report on a non-zero exit code (nothing was covered)", () => {
    expect(isUsableOcrReport({ manifest: { terminal_state: "failed" } }, 1)).toBe(false)
  })

  it("rejects a non-zero exit with no usable manifest", () => {
    expect(isUsableOcrReport(null, 1)).toBe(false)
    expect(isUsableOcrReport({}, 1)).toBe(false)
    expect(isUsableOcrReport({ manifest: {} }, 1)).toBe(false)
    expect(isUsableOcrReport({ manifest: { terminal_state: 123 } }, 1)).toBe(false)
  })
})

describe("isPartialOcrReport", () => {
  it("detects partial from top-level status or manifest terminal_state", () => {
    expect(isPartialOcrReport({ status: "partial" })).toBe(true)
    expect(isPartialOcrReport({ manifest: { terminal_state: "partial" } })).toBe(true)
    expect(isPartialOcrReport({ status: "complete", manifest: { terminal_state: "complete" } })).toBe(false)
    expect(isPartialOcrReport(null)).toBe(false)
  })

  it("detects partial from coverage failures even without terminal_state", () => {
    expect(isPartialOcrReport({
      manifest: { coverage: { selected: [{ path: "a.ts" }], failed: [{ path: "a.ts" }] } },
    })).toBe(true)
    expect(isPartialOcrReport({
      manifest: { coverage: { selected: [{ path: "a.ts" }], failed: [] } },
    })).toBe(false)
  })
})

describe("summarizePartialFailure", () => {
  it("returns null when nothing failed", () => {
    expect(
      summarizePartialFailure({
        manifest: {
          coverage: { selected: [{ path: "a.ts" }], completed: [{ path: "a.ts" }], failed: [] },
        },
      }),
    ).toBeNull()
  })

  it("returns null when coverage is absent", () => {
    expect(summarizePartialFailure({ manifest: {} })).toBeNull()
    expect(summarizePartialFailure(null)).toBeNull()
  })

  it("counts failed items and lists failure classifications", () => {
    const note = summarizePartialFailure({
      manifest: {
        coverage: {
          selected: [{ path: "a.ts" }, { path: "b.ts" }, { path: "c.ts" }],
          completed: [{ path: "a.ts" }],
          failed: [
            { path: "b.ts", classification: "timeout" },
            { path: "c.ts", classification: "timeout" },
          ],
        },
      },
    })
    expect(note).toBe("部分文件审核失败：2/3（timeout）")
  })

  it("deduplicates classifications", () => {
    const note = summarizePartialFailure({
      manifest: {
        coverage: {
          selected: [{ path: "a.ts" }, { path: "b.ts" }],
          completed: [],
          failed: [
            { path: "a.ts", classification: "provider" },
            { path: "b.ts", classification: "timeout" },
          ],
        },
      },
    })
    expect(note).toContain("2/2")
    expect(note).toContain("provider")
    expect(note).toContain("timeout")
  })

  it("tolerates failed items without classification", () => {
    const note = summarizePartialFailure({
      manifest: {
        coverage: {
          selected: [{ path: "a.ts" }],
          completed: [],
          failed: [{ path: "a.ts" }],
        },
      },
    })
    expect(note).toBe("部分文件审核失败：1/1")
  })
})
