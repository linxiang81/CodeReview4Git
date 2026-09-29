import { redirect } from "next/navigation"
import { getDb } from "@/db"
import { systemSettings } from "@/db/schema"
import { getSessionUser } from "@/lib/auth"
import { getReportPeriod, isAnonymousViewAllowed, SETTING_KEYS } from "@/lib/settings"
import { SettingsForm } from "@/components/settings-form"

export const dynamic = "force-dynamic"

export default async function SettingsPage() {
  const me = await getSessionUser()
  if (!me) redirect("/login")
  if (me.role !== "admin") redirect("/")

  const db = getDb()
  const rows = db.select().from(systemSettings).all()
  const map = new Map(rows.map((r) => [r.key, r.value ?? ""]))
  const settings = {
    baseUrl: map.get(SETTING_KEYS.baseUrl) ?? process.env.BASE_URL ?? "http://localhost:37031",
    reviewTimeoutMinutes: map.get(SETTING_KEYS.reviewTimeoutMinutes) ?? "120",
    weeklyCron: map.get(SETTING_KEYS.weeklyCron) ?? "0 23 * * 0",
    weeklyReportPeriod: getReportPeriod(),
    systemDingtalkUrl: map.get(SETTING_KEYS.systemDingtalkUrl) ?? "",
    systemDingtalkSecret: map.get(SETTING_KEYS.systemDingtalkSecret) ?? "",
    systemFeishuUrl: map.get(SETTING_KEYS.systemFeishuUrl) ?? "",
    systemFeishuSecret: map.get(SETTING_KEYS.systemFeishuSecret) ?? "",
    allowAnonymousView: isAnonymousViewAllowed(),
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">系统设置</h1>
      <SettingsForm initial={settings} />
    </div>
  )
}
