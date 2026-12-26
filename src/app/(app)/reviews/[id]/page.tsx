import type { Metadata } from "next"
import { eq } from "drizzle-orm"
import { notFound } from "next/navigation"
import { getDb } from "@/db"
import { reviewRecords } from "@/db/schema"
import { ReviewDetailView } from "@/components/review-detail-view"
import { getReviewCommitSha, isReviewVisibleToAnonymous, requireReviewViewAccess } from "@/lib/review-detail-access"
import { getSiteTitle } from "@/lib/settings"
import { formatReviewTitle } from "@/lib/site-title"

export const dynamic = "force-dynamic"

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params
  const recordId = Number(id)
  if (/[^0-9]/.test(id) || !Number.isSafeInteger(recordId) || recordId < 1) return {}
  return { title: formatReviewTitle(recordId, getSiteTitle()) }
}

export default async function ReviewDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireReviewViewAccess()
  const { id } = await params
  const recordId = Number(id)
  if (/[^0-9]/.test(id) || !Number.isSafeInteger(recordId) || recordId < 1) notFound()
  const record = getDb().select().from(reviewRecords).where(eq(reviewRecords.id, recordId)).get()
  if (!record) notFound()
  // 匿名仅允许查阅最近 7 天内的审核记录
  if (!user && !isReviewVisibleToAnonymous(record)) notFound()
  const sha = getReviewCommitSha(record)
  return <ReviewDetailView record={record} signedIn={!!user} commitHref={sha ? `/reviews/commit/${sha}` : undefined} />
}
