export const DEFAULT_SITE_TITLE = "CodeReview4Git"

/** 站点标题名称：空白/缺失回退默认值。 */
export function resolveSiteTitle(raw: string | null | undefined): string {
  const value = raw?.trim()
  return value ? value : DEFAULT_SITE_TITLE
}

/** 审核详情页标题，如 `#162·CodeReview4Git`。 */
export function formatReviewTitle(id: number, siteTitle: string): string {
  return `#${id}·${siteTitle}`
}
