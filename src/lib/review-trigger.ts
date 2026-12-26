/** 审核触发方式展示文案（未知值原样返回） */
export const REVIEW_TRIGGER_LABELS: Record<string, string> = {
  push: "推送审核",
  manual_branch: "手动分支",
  manual_commit: "手动提交",
  retry: "重试",
  schedule: "定时审核",
}

export function formatTriggerType(value: string): string {
  return Object.hasOwn(REVIEW_TRIGGER_LABELS, value) ? REVIEW_TRIGGER_LABELS[value] : value
}
