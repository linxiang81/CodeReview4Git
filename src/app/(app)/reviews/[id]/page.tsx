import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { reviewRecords } from "@/db/schema"
import { ReviewDetailView } from "@/components/review-detail-view"
import { getReviewCommitSha, requireReviewViewAccess } from "@/lib/review-detail-access"

export const dynamic = "force-dynamic"

export default async function ReviewDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireReviewViewAccess()
  const { id } = await params
  const record = getDb().select().from(reviewRecords).where(eq(reviewRecords.id, Number(id))).get()
  if (!record) {
    return <div className="p-6 text-muted-foreground">记录不存在</div>
  }
  const sha = getReviewCommitSha(record)
  return <ReviewDetailView record={record} signedIn={!!user} commitHref={sha ? `/reviews/commit/${sha}` : undefined} />
}
