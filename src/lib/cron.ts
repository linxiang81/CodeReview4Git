import cron from "node-cron"
import { getSettingWithDefault, SETTING_KEYS } from "@/lib/settings"

const globalState = globalThis as typeof globalThis & {
  __cr4g_cron?: { scheduled: boolean; task?: ReturnType<typeof cron.schedule> }
}

export function startCron() {
  if (!globalState.__cr4g_cron) globalState.__cr4g_cron = { scheduled: false }
  if (globalState.__cr4g_cron.scheduled) return
  const expr = getSettingWithDefault(SETTING_KEYS.weeklyCron, "0 23 * * 0")
  if (!cron.validate(expr)) {
    console.error(`[cron] 周报 cron 表达式无效: ${expr}，未调度`)
    return
  }
  const task = cron.schedule(
    expr,
    () => {
      void (async () => {
        try {
          const { generateWeeklyReport } = await import("@/lib/weekly")
          await generateWeeklyReport(new Date())
        } catch (e) {
          console.error("[cron] 周报生成失败:", (e as Error).message)
        }
      })()
    },
    { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  )
  globalState.__cr4g_cron = { scheduled: true, task }
}
