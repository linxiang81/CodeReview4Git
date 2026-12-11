import { describe, it, expect } from "vitest"
import { reviewScopeFromRecord } from "./git-scope"

describe("reviewScopeFromRecord", () => {
  it("maps a push record to a range scope (before/after SHAs)", () => {
    expect(
      reviewScopeFromRecord({
        triggerType: "push",
        fromRef: "b000000000000000000000000000000000000000",
        toRef: "a000000000000000000000000000000000000000",
        commitSha: null,
      }),
    ).toEqual({
      kind: "range",
      from: "b000000000000000000000000000000000000000",
      to: "a000000000000000000000000000000000000000",
    })
  })

  it("maps a retry of a push record to a range scope", () => {
    expect(
      reviewScopeFromRecord({
        triggerType: "retry",
        fromRef: "b000000000000000000000000000000000000000",
        toRef: "a000000000000000000000000000000000000000",
        commitSha: null,
      }),
    ).toEqual({ kind: "range", from: "b000000000000000000000000000000000000000", to: "a000000000000000000000000000000000000000" })
  })

  it("maps a manual_branch record to a range scope (branch names resolved later)", () => {
    expect(
      reviewScopeFromRecord({
        triggerType: "manual_branch",
        fromRef: "main",
        toRef: "feature/x",
        commitSha: null,
      }),
    ).toEqual({ kind: "range", from: "main", to: "feature/x" })
  })

  it("maps manual_commit with a start commit to a range scope (from..to)", () => {
    // 填了起始 commit 时 fromRef 与 toRef 都落库（目标 commit 同时进 commitSha）
    expect(
      reviewScopeFromRecord({
        triggerType: "manual_commit",
        fromRef: "b000000000000000000000000000000000000000",
        toRef: "c000000000000000000000000000000000000000",
        commitSha: "c000000000000000000000000000000000000000",
      }),
    ).toEqual({
      kind: "range",
      from: "b000000000000000000000000000000000000000",
      to: "c000000000000000000000000000000000000000",
    })
  })

  it("maps manual_commit to a single-commit scope, ignoring fromRef", () => {
    expect(
      reviewScopeFromRecord({
        triggerType: "manual_commit",
        fromRef: "main",
        toRef: null,
        commitSha: "c000000000000000000000000000000000000000",
      }),
    ).toEqual({ kind: "commit", sha: "c000000000000000000000000000000000000000" })
    expect(
      reviewScopeFromRecord({
        triggerType: "manual_commit",
        fromRef: null,
        toRef: null,
        commitSha: "c000000000000000000000000000000000000000",
      }),
    ).toEqual({ kind: "commit", sha: "c000000000000000000000000000000000000000" })
  })

  it("maps a retry of a manual_commit record to a single-commit scope", () => {
    expect(
      reviewScopeFromRecord({
        triggerType: "retry",
        fromRef: null,
        toRef: null,
        commitSha: "c000000000000000000000000000000000000000",
      }),
    ).toEqual({ kind: "commit", sha: "c000000000000000000000000000000000000000" })
  })

  it("returns null when no refs or commit are present", () => {
    expect(
      reviewScopeFromRecord({ triggerType: "push", fromRef: null, toRef: null, commitSha: null }),
    ).toBeNull()
    expect(
      reviewScopeFromRecord({ triggerType: "retry", fromRef: null, toRef: null, commitSha: null }),
    ).toBeNull()
  })

  it("prefers the range over a lone commitSha when from/to exist (mirrors OCR args order)", () => {
    expect(
      reviewScopeFromRecord({
        triggerType: "push",
        fromRef: "b000000000000000000000000000000000000000",
        toRef: "a000000000000000000000000000000000000000",
        commitSha: "c000000000000000000000000000000000000000",
      }),
    ).toEqual({ kind: "range", from: "b000000000000000000000000000000000000000", to: "a000000000000000000000000000000000000000" })
  })
})
