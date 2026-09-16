import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { llmConfigs, projects } from "@/db/schema"
import { requireAdmin, AuthError } from "@/lib/auth"
import { decryptSecret, encryptSecret } from "@/lib/crypto"

async function guard() {
  try {
    await requireAdmin()
    return null
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
}

const patchSchema = z.object({
  name: z.string().min(1).max(64).optional(),
  baseUrl: z.string().url().optional(),
  apiKey: z.string().min(1).max(256).optional(),
  modelName: z.string().min(1).max(128).optional(),
  enabled: z.boolean().optional(),
})

export async function PATCH(request: Request, ctx: RouteContext<"/api/llm-configs/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const configId = Number(id)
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
  const config = db.select().from(llmConfigs).where(eq(llmConfigs.id, configId)).get()
  if (!config) return NextResponse.json({ error: "配置不存在" }, { status: 404 })
  const { name, baseUrl, apiKey, modelName, enabled } = parsed.data
  const updates: Record<string, unknown> = {}
  if (name !== undefined) updates.name = name
  if (baseUrl !== undefined) updates.baseUrl = baseUrl
  if (apiKey !== undefined) updates.apiKeyEnc = encryptSecret(apiKey)
  if (modelName !== undefined) updates.modelName = modelName
  if (enabled !== undefined) updates.enabled = enabled
  if (Object.keys(updates).length > 0) {
    db.update(llmConfigs).set(updates).where(eq(llmConfigs.id, configId)).run()
  }
  return NextResponse.json({ ok: true })
}

export async function DELETE(request: Request, ctx: RouteContext<"/api/llm-configs/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const configId = Number(id)
  const db = getDb()
  const referenced = db.select().from(projects).where(eq(projects.llmConfigId, configId)).get()
  if (referenced) {
    return NextResponse.json({ error: "该配置正被项目引用，无法删除" }, { status: 409 })
  }
  db.delete(llmConfigs).where(eq(llmConfigs.id, configId)).run()
  return NextResponse.json({ ok: true })
}

export async function POST(request: Request, ctx: RouteContext<"/api/llm-configs/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const configId = Number(id)
  const db = getDb()
  const config = db.select().from(llmConfigs).where(eq(llmConfigs.id, configId)).get()
  if (!config) return NextResponse.json({ error: "配置不存在" }, { status: 404 })
  const apiKey = decryptSecret(config.apiKeyEnc)
  const url = config.baseUrl.replace(/\/+$/, "") + "/chat/completions"
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: config.modelName,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 8,
      }),
      signal: AbortSignal.timeout(20000),
    })
    if (res.status === 401 || res.status === 403) {
      return NextResponse.json({ ok: false, message: `认证失败 (HTTP ${res.status})` })
    }
    if (!res.ok) {
      return NextResponse.json({ ok: false, message: `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}` })
    }
    return NextResponse.json({ ok: true, message: `连接成功（模型 ${config.modelName}）` })
  } catch (e) {
    return NextResponse.json({ ok: false, message: `连接失败: ${(e as Error).message}` })
  }
}
