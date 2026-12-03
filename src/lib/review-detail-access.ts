import { and, desc, eq, inArray, sql } from "drizzle-orm"
import { redirect } from "next/navigation"
import { getDb } from "@/db"
import { reviewRecords } from "@/db/schema"
import { getSessionUser } from "@/lib/auth"
import { isAnonymousViewAllowed } from "@/lib/settings"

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
const hasPushTarget = sql`case ${reviewRecords.triggerType}
  when 'push' then 1
  when 'retry' then exists (
    with recursive source(id, trigger_type, retry_of_id) as (
      select r.id, r.trigger_type, r.retry_of_id from review_records r
      where r.id = ${reviewRecords.retryOfId} and r.id < ${reviewRecords.id}
      union all
      select r.id, r.trigger_type, r.retry_of_id from review_records r
      join source on r.id = source.retry_of_id and r.id < source.id
      where source.trigger_type = 'retry'
    )
    select 1 from source where trigger_type = 'push'
  )
  else 0
end`

export function getReviewCommitSha(record: typeof reviewRecords.$inferSelect) {
  if (isFullCommitSha(record.commitSha) &&
    (record.triggerType === "manual_commit" || record.triggerType === "retry")) {
    return record.commitSha.toLowerCase()
  }
  if (!isFullCommitSha(record.toRef)) return null
  if (record.triggerType === "push") return record.toRef.toLowerCase()
  if (record.triggerType !== "retry") return null

  const pushRetry = getDb().select({ id: reviewRecords.id }).from(reviewRecords)
    .where(and(eq(reviewRecords.id, record.id), hasPushTarget)).get()
  return pushRetry ? record.toRef.toLowerCase() : null
}

export function findLatestReviewByCommit(sha: string) {
  const db = getDb()
  const newestPush = db.select({ id: reviewRecords.id }).from(reviewRecords)
    .where(and(sql`${reviewRecords.toRef} collate nocase = ${sha}`, hasPushTarget))
    .orderBy(desc(reviewRecords.id)).limit(1)
  const newestManual = db.select({ id: reviewRecords.id }).from(reviewRecords)
    .where(and(
      sql`${reviewRecords.commitSha} collate nocase = ${sha}`,
      inArray(reviewRecords.triggerType, ["manual_commit", "retry"]),
    ))
    .orderBy(desc(reviewRecords.id)).limit(1)

  return db.select().from(reviewRecords).where(eq(reviewRecords.id, sql`
    max(coalesce((${newestPush}), 0), coalesce((${newestManual}), 0))
  `)).get()
}
