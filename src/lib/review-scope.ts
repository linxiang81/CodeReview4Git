/**
 * 审核范围语义的唯一事实源。
 *
 * 一条审核记录的范围形态只有两种：
 *  - **区间**：from + to 都有值 → 审 from..to 的全部变更（OCR 走 --from/--to）
 *  - **单提交**：只有 commitSha → 审该提交 vs 其父提交（OCR 走 --commit）
 *
 * worker 的 OCR 参数、提交数统计、提交列表快照、以及三处展示层
 * （审核列表页 / 详情页 / IM 通知）必须用同一套判定，否则会出现
 * 「页面显示区间、实际只审了单提交」这类不一致。
 *
 * 判定只看 from + to 是否都有值：存量 manual_commit 记录（旧逻辑只落
 * fromRef=起始 commit、toRef 为空，实际按单提交审核）据此仍被判为单提交。
 */

/** 审核记录的范围形态（只看 from/to，不看触发类型） */
export type ReviewScopeKind = "range" | "commit" | "none"

/** 从审核记录推导范围形态 */
export function reviewScopeKind(record: {
  fromRef: string | null
  toRef: string | null
  commitSha: string | null
}): ReviewScopeKind {
  if (record.fromRef && record.toRef) return "range"
  if (record.commitSha) return "commit"
  return "none"
}

/**
 * 格式化为展示文案。
 *
 * short=true 取前 7 位（列表页/通知用），short=false 取全量（详情页用）。
 * 区间终点用 toRef（与 OCR 的 --from/--to 一致），不是 commitSha。
 * baseFn 决定起点如何格式化（列表页/通知用 formatReviewBase，全零会显示「新分支首推」）。
 */
export function formatReviewScope(
  record: {
    fromRef: string | null
    toRef: string | null
    commitSha: string | null
  },
  short = false,
  baseFn: (ref: string | null, short?: boolean) => string = (ref, s) =>
    ref == null ? "-" : s ? ref.slice(0, 7) : ref,
): string {
  const kind = reviewScopeKind(record)
  if (kind === "range") {
    const to = short ? record.toRef!.slice(0, 7) : record.toRef!
    return baseFn(record.fromRef, short) + " → " + to
  }
  if (kind === "commit") {
    return short ? record.commitSha!.slice(0, 7) : record.commitSha!
  }
  return "-"
}
