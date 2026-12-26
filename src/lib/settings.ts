import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { systemSettings } from "@/db/schema"
import type { ReportPeriod } from "@/lib/report-range"
import { resolveSiteTitle } from "@/lib/site-title"

export const SETTING_KEYS = {
  baseUrl: "BASE_URL",
  siteTitle: "site_title",
  reviewTimeoutMinutes: "review_timeout_minutes",
  reviewConcurrency: "review_concurrency",
  reviewMaxParallel: "review_max_parallel",
  reviewLanguage: "review_language",
  weeklyCron: "weekly_cron",
  weeklyReportPeriod: "weekly_report_period",
  allowAnonymousView: "allow_anonymous_view",
} as const

export function getSetting(key: string): string | null {
  const db = getDb()
  const row = db.select().from(systemSettings).where(eq(systemSettings.key, key)).get()
  return row?.value ?? null
}

export function getSettingWithDefault(key: string, def: string): string {
  return getSetting(key) ?? def
}

export function setSetting(key: string, value: string): void {
  const db = getDb()
  const row = db.select().from(systemSettings).where(eq(systemSettings.key, key)).get()
  if (row) {
    db.update(systemSettings).set({ value }).where(eq(systemSettings.key, key)).run()
  } else {
    db.insert(systemSettings).values({ key, value }).run()
  }
}

export function getBaseUrl(): string {
  return getSettingWithDefault(SETTING_KEYS.baseUrl, process.env.BASE_URL || "http://localhost:37031")
}

/** 浏览器标签页标题中的站点名称；留空恢复默认 CodeReview4Git。 */
export function getSiteTitle(): string {
  return resolveSiteTitle(getSetting(SETTING_KEYS.siteTitle))
}

export function getReviewTimeoutMinutes(): number {
  const v = Number(getSettingWithDefault(SETTING_KEYS.reviewTimeoutMinutes, "120"))
  return Number.isFinite(v) && v > 0 ? v : 120
}

/** 单次审核的并行数量（OCR --concurrency）；非法/缺失回退 4。 */
export function getReviewConcurrency(): number {
  const v = Number(getSettingWithDefault(SETTING_KEYS.reviewConcurrency, "4"))
  return Number.isInteger(v) && v >= 1 && v <= 16 ? v : 4
}

/** 解析全局并行审核上限；非法/缺失回退 2。 */
export function parseReviewMaxParallel(raw: string | null): number {
  const v = Number(raw ?? "2")
  return Number.isInteger(v) && v >= 1 && v <= 16 ? v : 2
}

/** 全局同时运行的审核条数；非法/缺失回退 2。 */
export function getReviewMaxParallel(): number {
  return parseReviewMaxParallel(getSetting(SETTING_KEYS.reviewMaxParallel))
}

/** null 表示从未配置，空字符串表示已清空站点覆盖。 */
export function getReviewLanguage(): string | null {
  return getSetting(SETTING_KEYS.reviewLanguage)
}

/** 定时推送内容周期；非法/缺失回退 current。每次 cron 触发时实时读取。 */
export function getReportPeriod(): ReportPeriod {
  return getSetting(SETTING_KEYS.weeklyReportPeriod) === "previous" ? "previous" : "current"
}

/** 是否允许匿名（未登录）查看最近 7 天的审核记录（不含仪表盘与其他页面）；默认关闭。 */
export function isAnonymousViewAllowed(): boolean {
  return getSetting(SETTING_KEYS.allowAnonymousView) === "true"
}
