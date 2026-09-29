import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { systemSettings } from "@/db/schema"
import type { ReportPeriod } from "@/lib/report-range"

export const SETTING_KEYS = {
  baseUrl: "BASE_URL",
  reviewTimeoutMinutes: "review_timeout_minutes",
  weeklyCron: "weekly_cron",
  weeklyReportPeriod: "weekly_report_period",
  systemDingtalkUrl: "system_dingtalk_webhook_url",
  systemDingtalkSecret: "system_dingtalk_secret",
  systemFeishuUrl: "system_feishu_webhook_url",
  systemFeishuSecret: "system_feishu_secret",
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

export function getReviewTimeoutMinutes(): number {
  const v = Number(getSettingWithDefault(SETTING_KEYS.reviewTimeoutMinutes, "120"))
  return Number.isFinite(v) && v > 0 ? v : 120
}

/** 定时推送内容周期；非法/缺失回退 current。每次 cron 触发时实时读取。 */
export function getReportPeriod(): ReportPeriod {
  return getSetting(SETTING_KEYS.weeklyReportPeriod) === "previous" ? "previous" : "current"
}

/** 是否允许匿名（未登录）查看仪表盘与审核记录；默认关闭。 */
export function isAnonymousViewAllowed(): boolean {
  return getSetting(SETTING_KEYS.allowAnonymousView) === "true"
}
