import { and, desc, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm"
import { getDb, type Db } from "@/db"
import { reviewRecords } from "@/db/schema"

/** 仅作标记的 skipped 记录（不代表一次实际审核结果），不参与「最新有效记录」判定 */
export const DEDUP_MARKER_SKIP_REASONS = ["duplicate", "already_reviewed"] as const

const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i

/** 仅接受 40/64 位非全零十六进制完整 SHA，返回小写形式；否则 null */
export function normalizeFullCommitSha(value: string | null | undefined): string | null {
  if (!value) return null
  const v = value.toLowerCase()
  if (!FULL_SHA_RE.test(v) || !/[1-9a-f]/.test(v)) return null
  return v
}

/**
 * 该记录是否代表「目标提交已有有效审核结果（进行中或完整成功）」。
 * partial（部分文件未覆盖成功）不算有效结果，需要重审；历史数据中
 * status=success 且 errorMessage 非空同样按 partial 处理。
 */
export function isEffectivelyReviewed(record: {
  status: string
  errorMessage: string | null
}): boolean {
  if (record.status === "queued" || record.status === "running") return true
  if (record.status === "partial") return false
  return record.status === "success" && !record.errorMessage
}

/**
 * 列出该项目、该分支上「自动审核来源」的有效成功结果（供定时审核计算增量起点）。
 *
 * 只取 status="success" 且 errorMessage 为空的记录；partial/failed/queued/running 不算。
 * 自动审核来源 = push / schedule 及其 retry 链（不含手动审核，避免手动单提交成功
 * 把未审的历史提交“跳过”）。按 id 倒序返回目标 SHA（仅完整 SHA）。
 */
export function listSuccessfulAutoReviewsForBranch(
  projectId: number,
  branch: string,
): { id: number; sha: string }[] {
  const db = getDb()
  const rows = db
    .select({
      id: reviewRecords.id,
      triggerType: reviewRecords.triggerType,
      retryOfId: reviewRecords.retryOfId,
      commitSha: reviewRecords.commitSha,
      toRef: reviewRecords.toRef,
    })
    .from(reviewRecords)
    .where(
      and(
        eq(reviewRecords.projectId, projectId),
        eq(reviewRecords.branch, branch),
        eq(reviewRecords.status, "success"),
        isNull(reviewRecords.errorMessage),
        inArray(reviewRecords.triggerType, ["push", "schedule", "retry"]),
      ),
    )
    .orderBy(desc(reviewRecords.id))
    .all()
  if (rows.length === 0) return []

  // retry 链溯源：只按需向上批量查询 retry 的父记录，避免每次 tick 全量加载项目历史
  const kinds = new Map<number, { triggerType: string; retryOfId: number | null }>()
  for (const r of rows) kinds.set(r.id, { triggerType: r.triggerType, retryOfId: r.retryOfId })
  const missingParents = new Set<number>()
  function loadParents(ids: (number | null)[]) {
    const missing = [...new Set(ids)].filter(
      (id): id is number => id !== null && !kinds.has(id) && !missingParents.has(id),
    )
    if (missing.length === 0) return
    const found = new Set<number>()
    for (const r of db
      .select({
        id: reviewRecords.id,
        triggerType: reviewRecords.triggerType,
        retryOfId: reviewRecords.retryOfId,
      })
      .from(reviewRecords)
      .where(
        and(
          eq(reviewRecords.projectId, projectId),
          inArray(reviewRecords.id, missing),
        ),
      )
      .all()) {
      kinds.set(r.id, r)
      found.add(r.id)
    }
    // 负缓存：同一缺失父 id 不再重复查库
    for (const id of missing) if (!found.has(id)) missingParents.add(id)
  }
  loadParents(rows.filter((r) => r.triggerType === "retry").map((r) => r.retryOfId))
  function isAutoSource(row: typeof rows[number]): boolean {
    if (row.triggerType === "push" || row.triggerType === "schedule") return true
    if (row.triggerType !== "retry") return false
    let cur = row.retryOfId
    for (let hops = 0; hops < 64 && cur != null; hops++) {
      if (!kinds.has(cur)) loadParents([cur])
      const parent = kinds.get(cur)
      if (!parent) return false
      if (parent.triggerType === "push" || parent.triggerType === "schedule") return true
      if (parent.triggerType !== "retry") return false
      cur = parent.retryOfId
    }
    return false
  }

  const out: { id: number; sha: string }[] = []
  for (const row of rows) {
    if (!isAutoSource(row)) continue
    const sha = normalizeFullCommitSha(row.commitSha) ?? normalizeFullCommitSha(row.toRef)
    if (sha) out.push({ id: row.id, sha })
  }
  return out
}

/**
 * 查同一项目内、目标 commit id 相同的最新一条有效审核记录。
 *
 * 目标 commit id 的落库位置（复用现有列，不新增列）：
 *  - manual_commit / manual_branch / retry（手动来源）：commit_sha 存完整 SHA
 *  - push / push 重试：to_ref 存完整 SHA
 * 标记类 skipped（duplicate / already_reviewed）不参与判定，故按 id 倒序取到的
 * 是最近一次实际执行结果（queued/running/success/partial/failed/其他 skipped）。
 */
export function findLatestEffectiveReviewForCommit(
  projectId: number,
  sha: string,
  executor?: Pick<Db, "select">,
) {
  const normalized = normalizeFullCommitSha(sha)
  if (!normalized) return undefined
  const db = executor ?? getDb()
  return db
    .select()
    .from(reviewRecords)
    .where(
      and(
        eq(reviewRecords.projectId, projectId),
        or(
          sql`${reviewRecords.commitSha} collate nocase = ${normalized}`,
          and(
            inArray(reviewRecords.triggerType, ["push", "retry", "schedule"]),
            sql`${reviewRecords.toRef} collate nocase = ${normalized}`,
          ),
        ),
        or(
          isNull(reviewRecords.skipReason),
          notInArray(reviewRecords.skipReason, [...DEDUP_MARKER_SKIP_REASONS]),
        ),
      ),
    )
    .orderBy(desc(reviewRecords.id))
    .limit(1)
    .get()
}
