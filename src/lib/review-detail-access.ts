import { and, desc, eq, inArray, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/sqlite-core"
import { redirect } from "next/navigation"
import { getDb } from "@/db"
import { reviewRecords } from "@/db/schema"
import { getSessionUser } from "@/lib/auth"
import { isAnonymousViewAllowed } from "@/lib/settings"

import { ANONYMOUS_REVIEW_WINDOW_DAYS } from "@/lib/anonymous-view"

export { ANONYMOUS_REVIEW_WINDOW_DAYS }
const ANONYMOUS_REVIEW_WINDOW_MS = ANONYMOUS_REVIEW_WINDOW_DAYS * 24 * 60 * 60 * 1000

/** 匿名可查看的最早创建时间（ISO），早于该时间的审核记录匿名不可见 */
export function anonymousReviewCutoff(nowMs: number = Date.now()): string {
  return new Date(nowMs - ANONYMOUS_REVIEW_WINDOW_MS).toISOString()
}

/** 该审核记录在匿名查看时是否仍可见（创建时间在最近 7 天内） */
export function isReviewVisibleToAnonymous(
  record: { createdAt: string },
  nowMs: number = Date.now(),
): boolean {
  const ts = Date.parse(record.createdAt)
  return Number.isFinite(ts) && ts >= nowMs - ANONYMOUS_REVIEW_WINDOW_MS
}

export async function requireReviewViewAccess() {
  const user = await getSessionUser()
  if (!user && !isAnonymousViewAllowed()) redirect("/login")
  if (user?.mustChangePassword) redirect("/change-password")
  return user
}

export function isFullCommitSha(value: string | null): value is string {
  return value !== null && (value.length === 40 || value.length === 64) &&
    !/[^0-9a-f]/i.test(value) && /[1-9a-f]/i.test(value)
}

// Push retries store a SHA in to_ref. Branch-comparison retries store a branch name there.
const original = alias(reviewRecords, "original")
/** 记录源头是否为自动审核（push/schedule，含其重试链）。用于把自动审核的判重与手动审核隔开 */
export const hasAutoTarget = sql`case ${reviewRecords.triggerType}
  when 'push' then 1
  when 'schedule' then 1
  when 'retry' then exists (
    with recursive source(id, kind, parent_id) as (
      select ${original.id}, ${original.triggerType}, ${original.retryOfId}
      from ${reviewRecords} as ${original}
      where ${original.id} = ${reviewRecords.retryOfId} and ${original.id} < ${reviewRecords.id}
      union all
      select ${original.id}, ${original.triggerType}, ${original.retryOfId}
      from ${reviewRecords} as ${original}
      join source on ${original.id} = source.parent_id and ${original.id} < source.id
      where source.kind = 'retry'
    )
    select 1 from source where kind in ('push', 'schedule')
  )
  else 0
end`

export function getReviewCommitSha(record: typeof reviewRecords.$inferSelect) {
  if (isFullCommitSha(record.commitSha) &&
    (record.triggerType === "manual_commit" ||
      record.triggerType === "manual_branch" ||
      record.triggerType === "schedule" ||
      record.triggerType === "retry")) {
    return record.commitSha.toLowerCase()
  }
  if (!isFullCommitSha(record.toRef)) return null
  if (record.triggerType === "push" || record.triggerType === "schedule") {
    return record.toRef.toLowerCase()
  }
  if (record.triggerType !== "retry") return null

  const autoRetry = getDb().select({ id: reviewRecords.id }).from(reviewRecords)
    .where(and(eq(reviewRecords.id, record.id), hasAutoTarget)).get()
  return autoRetry ? record.toRef.toLowerCase() : null
}

export function findLatestReviewByCommit(sha: string) {
  const db = getDb()
  const newestAuto = db.select({ id: reviewRecords.id }).from(reviewRecords)
    .where(and(sql`${reviewRecords.toRef} collate nocase = ${sha}`, hasAutoTarget))
    .orderBy(desc(reviewRecords.id)).limit(1)
  const newestByCommitSha = db.select({ id: reviewRecords.id }).from(reviewRecords)
    .where(and(
      sql`${reviewRecords.commitSha} collate nocase = ${sha}`,
      inArray(reviewRecords.triggerType, ["manual_commit", "manual_branch", "schedule", "retry"]),
    ))
    .orderBy(desc(reviewRecords.id)).limit(1)

  return db.select().from(reviewRecords).where(eq(reviewRecords.id, sql`
    max(coalesce((${newestAuto}), 0), coalesce((${newestByCommitSha}), 0))
  `)).get()
}
