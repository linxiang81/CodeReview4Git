import { notFound } from "next/navigation"
import { ReviewDetailView } from "@/components/review-detail-view"
import { findLatestReviewByCommit, isFullCommitSha, requireReviewViewAccess } from "@/lib/review-detail-access"

export const dynamic = "force-dynamic"

export default async function CommitReviewPage({ params }: { params: Promise<{ commitId: string }> }) {
  const user = await requireReviewViewAccess()
  const { commitId } = await params
  if (!isFullCommitSha(commitId)) notFound()
  const record = findLatestReviewByCommit(commitId)
  if (!record) notFound()

  return (
    <main className="min-w-0 p-6">
      <ReviewDetailView record={record} signedIn={!!user} commitPage />
    </main>
  )
}
