import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import { REVIEW_STATUS_LABEL } from "@/lib/review-status"

function statusVariant(status: string): "default" | "secondary" | "destructive" | "outline" | "warning" {
  if (status === "success") return "default"
  if (status === "failed") return "destructive"
  if (status === "running") return "outline"
  if (status === "partial") return "warning"
  return "secondary"
}

/** 审核状态徽章：所有状态统一宽度，保证不同行的包围框大小一致 */
export function ReviewStatusBadge({ status, className }: { status: string; className?: string }) {
  return (
    <Badge variant={statusVariant(status)} className={cn("w-16 justify-center whitespace-nowrap", className)}>
      {REVIEW_STATUS_LABEL[status as keyof typeof REVIEW_STATUS_LABEL] ?? status}
    </Badge>
  )
}
