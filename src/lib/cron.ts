import cron from "node-cron"
import { getSettingWithDefault, SETTING_KEYS } from "@/lib/settings"

const globalState = globalThis as typeof globalThis & {
  __cr4g_cron?: { scheduled: boolean; task?: ReturnType<typeof cron.schedule> }
}

function schedule(): boolean {
  const expr = getSettingWithDefault(SETTING_KEYS.weeklyCron, "0 23 * * 0")
  if (!cron.validate(expr)) {
    console.error(`[cron] 工作报告 cron 表达式无效: ${expr}，未调度`)
    return false
  }
  const task = cron.schedule(
    expr,
    () => {
      void (async () => {
        try {
          const { pushScheduledNotification } = await import("@/lib/reports")
          await pushScheduledNotification(new Date())
        } catch (e) {
          console.error("[cron] 工作报告（周）生成失败:", (e as Error).message)
        }
      })()
    },
    { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
  )
  globalState.__cr4g_cron = { scheduled: true, task }
  console.log(`[cron] 工作报告调度已更新: ${expr}`)
  return true
}

export function startCron() {
  if (globalState.__cr4g_cron?.scheduled) return
  schedule()
}

export function isValidCron(expr: string): boolean {
  return cron.validate(expr)
}

/** 系统设置修改 weeklyCron 后热更新调度（无需重启） */
export function restartCron(): boolean {
  globalState.__cr4g_cron?.task?.stop()
  globalState.__cr4g_cron = { scheduled: false }
  return schedule()
}
