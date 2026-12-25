export const REVIEW_STATUSES = [
  "queued",
  "running",
  "success",
  "partial",
  "failed",
  "skipped",
] as const

export const REVIEW_STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  running: "审核中",
  success: "完成",
  partial: "部分完成",
  failed: "失败",
  skipped: "跳过",
}

/** 报告已落盘可用（含部分完成）的状态 */
export function isReportUsableStatus(status: string): boolean {
  return status === "success" || status === "partial"
}
