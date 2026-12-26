import type { Metadata } from "next"
import { connection } from "next/server"
import { eq } from "drizzle-orm"
import { notFound } from "next/navigation"
import { getDb } from "@/db"
import { reviewRecords } from "@/db/schema"
import { getSessionUser } from "@/lib/auth"
import { ReviewDetailView } from "@/components/review-detail-view"
import { getReviewCommitSha, isReviewVisibleToAnonymous, requireReviewViewAccess } from "@/lib/review-detail-access"
import { parseReviewId } from "@/lib/review-id"
import { getSiteTitle, isAnonymousViewAllowed } from "@/lib/settings"
import { formatReviewTitle } from "@/lib/site-title"

export const dynamic = "force-dynamic"

async function getVisibleReviewForMetadata(id: string) {
  const recordId = parseReviewId(id)
  if (recordId === null) return null
  const user = await getSessionUser()
  if (user?.mustChangePassword) return null
  if (!user && !isAnonymousViewAllowed()) return null
  const record = getDb()
    .select({ id: reviewRecords.id, createdAt: reviewRecords.createdAt })
    .from(reviewRecords)
    .where(eq(reviewRecords.id, recordId))
    .get()
  if (!record) return null
  if (!user && !isReviewVisibleToAnonymous(record)) return null
  return record
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params
  await connection()
  const record = await getVisibleReviewForMetadata(id)
  if (!record) return {}
  return { title: formatReviewTitle(record.id, getSiteTitle()) }
}

export default async function ReviewDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireReviewViewAccess()
  const { id } = await params
  const recordId = parseReviewId(id)
  if (recordId === null) notFound()
  const record = getDb().select().from(reviewRecords).where(eq(reviewRecords.id, recordId)).get()
  if (!record) notFound()
  // 匿名仅允许查阅最近 7 天内的审核记录
  if (!user && !isReviewVisibleToAnonymous(record)) notFound()
  const sha = getReviewCommitSha(record)
  return <ReviewDetailView record={record} signedIn={!!user} commitHref={sha ? `/reviews/commit/${sha}` : undefined} />
}
