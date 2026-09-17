import { NextResponse } from "next/server"
import { z } from "zod"
import { requireAdmin, AuthError } from "@/lib/auth"
import { getDb } from "@/db"
import { systemSettings } from "@/db/schema"
import { setSetting, SETTING_KEYS } from "@/lib/settings"
import { startViewerIfPossible } from "@/lib/ocr-viewer"

export async function GET(request: Request) {
  try {
    await requireAdmin()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  const db = getDb()
  const rows = db.select().from(systemSettings).all()
  const map = new Map(rows.map((r) => [r.key, r.value]))
  return NextResponse.json({
    settings: {
      baseUrl: map.get(SETTING_KEYS.baseUrl) ?? process.env.BASE_URL ?? "",
      reviewTimeoutMinutes: map.get(SETTING_KEYS.reviewTimeoutMinutes) ?? "120",
      weeklyCron: map.get(SETTING_KEYS.weeklyCron) ?? "0 23 * * 0",
      weeklyReportPeriod: map.get(SETTING_KEYS.weeklyReportPeriod) ?? "current",
      systemDingtalkUrl: map.get(SETTING_KEYS.systemDingtalkUrl) ?? "",
      systemDingtalkSecret: map.get(SETTING_KEYS.systemDingtalkSecret) ?? "",
      systemFeishuUrl: map.get(SETTING_KEYS.systemFeishuUrl) ?? "",
      systemFeishuSecret: map.get(SETTING_KEYS.systemFeishuSecret) ?? "",
      ocrViewerPort: map.get(SETTING_KEYS.ocrViewerPort) ?? "5483",
    },
  })
}

const putSchema = z.object({
  baseUrl: z.string().url().optional(),
  reviewTimeoutMinutes: z.number().int().min(1).max(10080).optional(),
  weeklyCron: z.string().max(64).optional(),
  weeklyReportPeriod: z.enum(["current", "previous"]).optional(),
  systemDingtalkUrl: z.string().max(512).optional(),
  systemDingtalkSecret: z.string().max(128).optional(),
  systemFeishuUrl: z.string().max(512).optional(),
  systemFeishuSecret: z.string().max(128).optional(),
  ocrViewerPort: z.string().regex(/^\d{1,5}$/).optional(),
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
  if (d.weeklyCron !== undefined) {
    // 先校验再写库，无效表达式直接拒绝
    const { isValidCron } = await import("@/lib/cron")
    if (!isValidCron(d.weeklyCron)) {
      return NextResponse.json({ error: `cron 表达式无效: ${d.weeklyCron}` }, { status: 400 })
    }
  }
  if (d.baseUrl !== undefined) setSetting(SETTING_KEYS.baseUrl, d.baseUrl)
  if (d.reviewTimeoutMinutes !== undefined)
    setSetting(SETTING_KEYS.reviewTimeoutMinutes, String(d.reviewTimeoutMinutes))
  if (d.weeklyCron !== undefined) setSetting(SETTING_KEYS.weeklyCron, d.weeklyCron)
  if (d.weeklyReportPeriod !== undefined)
    setSetting(SETTING_KEYS.weeklyReportPeriod, d.weeklyReportPeriod)
  if (d.systemDingtalkUrl !== undefined) setSetting(SETTING_KEYS.systemDingtalkUrl, d.systemDingtalkUrl)
  if (d.systemDingtalkSecret !== undefined)
    setSetting(SETTING_KEYS.systemDingtalkSecret, d.systemDingtalkSecret)
  if (d.systemFeishuUrl !== undefined) setSetting(SETTING_KEYS.systemFeishuUrl, d.systemFeishuUrl)
  if (d.systemFeishuSecret !== undefined)
    setSetting(SETTING_KEYS.systemFeishuSecret, d.systemFeishuSecret)
  if (d.ocrViewerPort !== undefined) setSetting(SETTING_KEYS.ocrViewerPort, d.ocrViewerPort)
  if (d.weeklyCron !== undefined) {
    // cron 表达式变更后热更新调度，无需重启
    const { restartCron } = await import("@/lib/cron")
    restartCron()
  }
  return NextResponse.json({ ok: true })
}

export async function POST(request: Request) {
  try {
    await requireAdmin()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  const ok = await startViewerIfPossible()
  return NextResponse.json({ ok, message: ok ? "OCR viewer 已就绪" : "启动请求已发出或失败，请稍后检查" })
}
