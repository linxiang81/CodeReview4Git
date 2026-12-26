import { NextResponse } from "next/server"
import { z } from "zod"
import { requireAdmin, AuthError } from "@/lib/auth"
import { getDb } from "@/db"
import { getReportPeriod, getReviewConcurrency, getReviewLanguage, getReviewMaxParallel, getSetting, getSiteTitle, isAnonymousViewAllowed, setSetting, SETTING_KEYS } from "@/lib/settings"
import {
  findMissingConfigIds,
  getSystemNotifyConfigIds,
  setSystemNotifyConfigs,
} from "@/lib/notification-configs"

export async function GET() {
  try {
    await requireAdmin()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  const db = getDb()
  return NextResponse.json({
    settings: {
      baseUrl: getSetting(SETTING_KEYS.baseUrl) ?? process.env.BASE_URL ?? "",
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
    },
  })
}

const putSchema = z.object({
  baseUrl: z.string().url().optional(),
  siteTitle: z.string()
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, "站点标题名称必须为单行文本")
    .trim()
    .max(64, "站点标题名称不能超过 64 个字符")
    .optional(),
  reviewTimeoutMinutes: z.number().int().min(1).max(10080).optional(),
  reviewConcurrency: z.number().int().min(1).max(16).optional(),
  reviewMaxParallel: z.number().int().min(1).max(16).optional(),
  reviewLanguage: z.string()
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, "审核输出语言必须为单行文本")
    .refine((value) => value === "" || value.trim().length > 0, "审核输出语言不能只包含空白字符")
    .trim()
    .max(64)
    .optional(),
  weeklyCron: z.string().max(64).optional(),
  weeklyReportPeriod: z.enum(["current", "previous"]).optional(),
  systemReportNotifyConfigIds: z.array(z.number().int().positive()).max(20).optional(),
  systemAlertNotifyConfigIds: z.array(z.number().int().positive()).max(20).optional(),
  allowAnonymousView: z.boolean().optional(),
})

export async function PUT(request: Request) {
  try {
    await requireAdmin()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "请求体格式错误" }, { status: 400 })
  }
  const parsed = putSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join("; ") },
      { status: 400 },
    )
  }
  const d = parsed.data
  const db = getDb()
  if (d.weeklyCron !== undefined) {
    // 先校验再写库，无效表达式直接拒绝
    const { isValidCron } = await import("@/lib/cron")
    if (!isValidCron(d.weeklyCron)) {
      return NextResponse.json({ error: `cron 表达式无效: ${d.weeklyCron}` }, { status: 400 })
    }
  }
  if (d.systemReportNotifyConfigIds !== undefined) {
    const missing = findMissingConfigIds(d.systemReportNotifyConfigIds, db)
    if (missing.length > 0) {
      return NextResponse.json({ error: `通知配置不存在: ${missing.join(", ")}` }, { status: 400 })
    }
  }
  if (d.systemAlertNotifyConfigIds !== undefined) {
    const missing = findMissingConfigIds(d.systemAlertNotifyConfigIds, db)
    if (missing.length > 0) {
      return NextResponse.json({ error: `通知配置不存在: ${missing.join(", ")}` }, { status: 400 })
    }
  }
  if (d.baseUrl !== undefined) setSetting(SETTING_KEYS.baseUrl, d.baseUrl)
  if (d.siteTitle !== undefined) setSetting(SETTING_KEYS.siteTitle, d.siteTitle)
  if (d.reviewTimeoutMinutes !== undefined)
    setSetting(SETTING_KEYS.reviewTimeoutMinutes, String(d.reviewTimeoutMinutes))
  if (d.reviewConcurrency !== undefined)
    setSetting(SETTING_KEYS.reviewConcurrency, String(d.reviewConcurrency))
  if (d.reviewMaxParallel !== undefined) {
    setSetting(SETTING_KEYS.reviewMaxParallel, String(d.reviewMaxParallel))
    // 立即按新上限补位；调小只停止派发新任务，不终止已运行审核
    const { notifyWorker } = await import("@/lib/worker")
    notifyWorker()
  }
  if (d.reviewLanguage !== undefined) setSetting(SETTING_KEYS.reviewLanguage, d.reviewLanguage)
  if (d.weeklyCron !== undefined) setSetting(SETTING_KEYS.weeklyCron, d.weeklyCron)
  if (d.weeklyReportPeriod !== undefined)
    setSetting(SETTING_KEYS.weeklyReportPeriod, d.weeklyReportPeriod)
  if (d.systemReportNotifyConfigIds !== undefined)
    setSystemNotifyConfigs("report", d.systemReportNotifyConfigIds, db)
  if (d.systemAlertNotifyConfigIds !== undefined)
    setSystemNotifyConfigs("alert", d.systemAlertNotifyConfigIds, db)
  if (d.allowAnonymousView !== undefined)
    setSetting(SETTING_KEYS.allowAnonymousView, d.allowAnonymousView ? "true" : "false")
  if (d.weeklyCron !== undefined) {
    // cron 表达式变更后热更新调度，无需重启
    const { restartCron } = await import("@/lib/cron")
    restartCron()
  }
  return NextResponse.json({ ok: true })
}
