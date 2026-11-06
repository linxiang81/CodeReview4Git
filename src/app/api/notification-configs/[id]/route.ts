import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { notificationConfigs } from "@/db/schema"
import { requireAdmin, AuthError } from "@/lib/auth"
import { encryptSecret } from "@/lib/crypto"
import { isNotifyConfigInUse, resolveNotifyConfig } from "@/lib/notification-configs"

async function guard() {
  try {
    await requireAdmin()
    return null
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
}

/** 路由参数 id → 正整数 id；非法时返回 400 而不是拿 NaN 去查库 */
function parseConfigId(id: string): number | null {
  const n = Number(id)
  return Number.isInteger(n) && n > 0 ? n : null
}

const patchSchema = z.object({
  name: z.string().min(1).max(64).optional(),
  platform: z.enum(["dingtalk", "feishu"]).optional(),
  webhookUrl: z.string().url().max(512).optional(),
  secret: z.string().max(128).optional(),
  enabled: z.boolean().optional(),
})

export async function PATCH(request: Request, ctx: RouteContext<"/api/notification-configs/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const configId = parseConfigId(id)
  if (configId === null) {
    return NextResponse.json({ error: "配置 ID 无效" }, { status: 400 })
  }
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "请求体格式错误" }, { status: 400 })
  }
  const parsed = patchSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join("; ") },
      { status: 400 },
    )
  }
  const db = getDb()
  const config = db
    .select()
    .from(notificationConfigs)
    .where(eq(notificationConfigs.id, configId))
    .get()
  if (!config) return NextResponse.json({ error: "通知配置不存在" }, { status: 404 })
  const { name, platform, webhookUrl, secret, enabled } = parsed.data
  const updates: Record<string, unknown> = {}
  if (name !== undefined) updates.name = name
  if (platform !== undefined) updates.platform = platform
  if (webhookUrl !== undefined) updates.webhookUrlEnc = encryptSecret(webhookUrl)
  // 加签密钥留空 = 保持不变（与 LLM 配置的 apiKey 同款处理）
  if (secret !== undefined && secret !== "") updates.secretEnc = encryptSecret(secret)
  if (enabled !== undefined) updates.enabled = enabled
  if (Object.keys(updates).length > 0) {
    db.update(notificationConfigs).set(updates).where(eq(notificationConfigs.id, configId)).run()
  }
  return NextResponse.json({ ok: true })
}

export async function DELETE(request: Request, ctx: RouteContext<"/api/notification-configs/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const configId = parseConfigId(id)
  if (configId === null) {
    return NextResponse.json({ error: "配置 ID 无效" }, { status: 400 })
  }
  const db = getDb()
  const config = db
    .select()
    .from(notificationConfigs)
    .where(eq(notificationConfigs.id, configId))
    .get()
  if (!config) return NextResponse.json({ error: "通知配置不存在" }, { status: 404 })
  if (isNotifyConfigInUse(configId, db)) {
    return NextResponse.json({ error: "该通知配置正被引用，无法删除" }, { status: 409 })
  }
  db.delete(notificationConfigs).where(eq(notificationConfigs.id, configId)).run()
  return NextResponse.json({ ok: true })
}

/** 测试推送：按已保存的配置真实发一条消息 */
export async function POST(request: Request, ctx: RouteContext<"/api/notification-configs/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const configId = parseConfigId(id)
  if (configId === null) {
    return NextResponse.json({ error: "配置 ID 无效" }, { status: 400 })
  }
  const db = getDb()
  const config = db
    .select()
    .from(notificationConfigs)
    .where(eq(notificationConfigs.id, configId))
    .get()
  if (!config) return NextResponse.json({ error: "通知配置不存在" }, { status: 404 })
  const resolved = resolveNotifyConfig(configId, db)
  if (!resolved) {
    return NextResponse.json({ ok: false, message: "通知配置解密失败，无法测试" }, { status: 400 })
  }
  const { sendDingtalk, sendFeishu } = await import("@/lib/notify")
  const title = "通知配置测试"
  const markdown = `**通知配置**: ${resolved.name}\n\n这是一条来自 CodeReview4Git 的测试推送消息。`
  const text = `通知配置: ${resolved.name}\n\n这是一条来自 CodeReview4Git 的测试推送消息。`
  const result =
    resolved.platform === "dingtalk"
      ? await sendDingtalk(resolved.webhookUrl, resolved.secret, title, markdown)
      : await sendFeishu(resolved.webhookUrl, resolved.secret, title, text)
  return NextResponse.json(result)
}
