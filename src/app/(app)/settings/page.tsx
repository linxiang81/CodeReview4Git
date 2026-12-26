import { redirect } from "next/navigation"
import { asc } from "drizzle-orm"
import { getDb } from "@/db"
import { notificationConfigs } from "@/db/schema"
import { getSessionUser } from "@/lib/auth"
import { getReportPeriod, getReviewConcurrency, getReviewLanguage, getReviewMaxParallel, getSetting, getSiteTitle, isAnonymousViewAllowed, SETTING_KEYS } from "@/lib/settings"
import { getSystemNotifyConfigIds } from "@/lib/notification-configs"
import { SettingsForm } from "@/components/settings-form"

export const dynamic = "force-dynamic"

export default async function SettingsPage() {
  const me = await getSessionUser()
  if (!me) redirect("/login")
  if (me.role !== "admin") redirect("/")

  const db = getDb()
  const settings = {
    baseUrl: getSetting(SETTING_KEYS.baseUrl) ?? process.env.BASE_URL ?? "http://localhost:37031",
    siteTitle: getSiteTitle(),
    reviewTimeoutMinutes: getSetting(SETTING_KEYS.reviewTimeoutMinutes) ?? "120",
    reviewConcurrency: String(getReviewConcurrency()),
    reviewMaxParallel: String(getReviewMaxParallel()),
    reviewLanguage: getReviewLanguage(),
    weeklyCron: getSetting(SETTING_KEYS.weeklyCron) ?? "0 23 * * 0",
    weeklyReportPeriod: getReportPeriod(),
    systemReportNotifyConfigIds: getSystemNotifyConfigIds("report", db),
    systemAlertNotifyConfigIds: getSystemNotifyConfigIds("alert", db),
    allowAnonymousView: isAnonymousViewAllowed(),
  }
  const notifyOptions = db
    .select({
      id: notificationConfigs.id,
      name: notificationConfigs.name,
      platform: notificationConfigs.platform,
      enabled: notificationConfigs.enabled,
    })
    .from(notificationConfigs)
    .orderBy(asc(notificationConfigs.id))
    .all()

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">系统设置</h1>
      <SettingsForm initial={settings} notifyOptions={notifyOptions} />
    </div>
  )
}
