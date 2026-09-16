import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { notifyChannels } from "@/db/schema"
import { requireAdmin, AuthError } from "@/lib/auth"
import { encryptSecret } from "@/lib/crypto"

async function guard() {
  try {
    await requireAdmin()
    return null
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
}

const putSchema = z.object({
  dingtalkWebhookUrl: z.string().url().nullable().optional(),
  dingtalkSecret: z.string().max(128).optional(),
  feishuWebhookUrl: z.string().url().nullable().optional(),
  feishuSecret: z.string().max(128).optional(),
})

export async function PUT(request: Request, ctx: RouteContext<"/api/projects/[id]/notify-channel">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const projectId = Number(id)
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
  const { dingtalkWebhookUrl, dingtalkSecret, feishuWebhookUrl, feishuSecret } = parsed.data
  const db = getDb()
  const existing = db.select().from(notifyChannels).where(eq(notifyChannels.projectId, projectId)).get()
  const updates: Record<string, unknown> = {}
  if (dingtalkWebhookUrl !== undefined) updates.dingtalkWebhookUrl = dingtalkWebhookUrl
  if (dingtalkSecret !== undefined && dingtalkSecret !== "") {
    updates.dingtalkSecretEnc = encryptSecret(dingtalkSecret)
  }
  if (feishuWebhookUrl !== undefined) updates.feishuWebhookUrl = feishuWebhookUrl
  if (feishuSecret !== undefined && feishuSecret !== "") {
    updates.feishuSecretEnc = encryptSecret(feishuSecret)
  }
  if (existing) {
    if (Object.keys(updates).length > 0) {
      db.update(notifyChannels).set(updates).where(eq(notifyChannels.id, existing.id)).run()
    }
  } else {
    db.insert(notifyChannels)
      .values({
        projectId,
        dingtalkWebhookUrl: dingtalkWebhookUrl ?? null,
        feishuWebhookUrl: feishuWebhookUrl ?? null,
        ...updates,
      })
      .run()
  }
  return NextResponse.json({ ok: true })
}
