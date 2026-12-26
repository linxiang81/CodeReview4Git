import { reviewRecords } from "@/db/schema"

/** 与 review_records.status 的 schema 枚举同源，新增状态只需改 schema */
export const REVIEW_STATUSES = reviewRecords.status.enumValues
export type ReviewStatus = (typeof REVIEW_STATUSES)[number]

export const REVIEW_STATUS_LABEL: Record<ReviewStatus, string> = {
  queued: "排队中",
  running: "审核中",
  success: "完成",
  partial: "部分完成",
  failed: "失败",
  skipped: "跳过",
}

/** 列表徽章使用的短标签（仅列表展示用，其余场景用完整名称） */
export const REVIEW_STATUS_LIST_LABEL: Record<ReviewStatus, string> = {
  ...REVIEW_STATUS_LABEL,
  partial: "部分",
}

/** 报告已落盘可用（含部分完成）的状态 */
export function isReportUsableStatus(status: string): status is "success" | "partial" {
  return status === "success" || status === "partial"
}
