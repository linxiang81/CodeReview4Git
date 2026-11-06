import { NextResponse } from "next/server"
import { z } from "zod"
import { getDb } from "@/db"
import { notificationConfigs } from "@/db/schema"
import { requireAdmin, AuthError, nowIso } from "@/lib/auth"
import { encryptSecret } from "@/lib/crypto"
import {
  isNotifyConfigInUse,
  listNotifyConfigs,
  previewWebhookUrl,
} from "@/lib/notification-configs"

export async function GET() {
  try {
    await requireAdmin()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  const db = getDb()
  const rows = listNotifyConfigs(db)
  return NextResponse.json({
    notificationConfigs: rows.map((r) => ({
      id: r.id,
      name: r.name,
      platform: r.platform,
      enabled: r.enabled,
      createdAt: r.createdAt,
      // webhook 地址加密存储，这里只给脱敏预览，不回显原文
      webhookPreview: previewWebhookUrl(r.webhookUrlEnc),
      hasSecret: !!r.secretEnc,
      inUse: isNotifyConfigInUse(r.id, db),
    })),
  })
}

const createSchema = z.object({
  name: z.string().min(1).max(64),
  platform: z.enum(["dingtalk", "feishu"]),
  webhookUrl: z.string().url().max(512),
  secret: z.string().max(128).optional(),
  enabled: z.boolean().default(true),
})

export async function POST(request: Request) {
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
  const parsed = createSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join("; ") },
      { status: 400 },
    )
  }
  const { name, platform, webhookUrl, secret, enabled } = parsed.data
  const db = getDb()
  const result = db
    .insert(notificationConfigs)
    .values({
      name,
      platform,
      webhookUrlEnc: encryptSecret(webhookUrl),
      secretEnc: secret ? encryptSecret(secret) : null,
      enabled,
      createdAt: nowIso(),
    })
    .run()
  return NextResponse.json({ ok: true, id: Number(result.lastInsertRowid) })
}
