import { and, desc, eq, inArray, isNull, notInArray, or, sql } from "drizzle-orm"
import { getDb } from "@/db"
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
 * 查同一项目内、目标 commit id 相同的最新一条有效审核记录。
 *
 * 目标 commit id 的落库位置（复用现有列，不新增列）：
 *  - manual_commit / manual_branch / retry（手动来源）：commit_sha 存完整 SHA
 *  - push / push 重试：to_ref 存完整 SHA
 * 标记类 skipped（duplicate / already_reviewed）不参与判定，故按 id 倒序取到的
 * 是最近一次实际执行结果（queued/running/success/partial/failed/其他 skipped）。
 */
export function findLatestEffectiveReviewForCommit(projectId: number, sha: string) {
  const normalized = normalizeFullCommitSha(sha)
  if (!normalized) return undefined
  const db = getDb()
  return db
    .select()
    .from(reviewRecords)
    .where(
      and(
        eq(reviewRecords.projectId, projectId),
        or(
          sql`${reviewRecords.commitSha} collate nocase = ${normalized}`,
          and(
            inArray(reviewRecords.triggerType, ["push", "retry"]),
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
