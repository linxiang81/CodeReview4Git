/** 解析审核记录 ID；非法格式返回 null。 */
export function parseReviewId(id: string): number | null {
  if (/[^0-9]/.test(id)) return null
  const recordId = Number(id)
  return Number.isSafeInteger(recordId) && recordId >= 1 ? recordId : null
}
