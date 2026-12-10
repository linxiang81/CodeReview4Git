import { NextResponse } from "next/server"
import { and, eq, isNull } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { llmConfigs, projects } from "@/db/schema"
import { requireAdmin, AuthError } from "@/lib/auth"
import { decryptSecret, encryptSecret } from "@/lib/crypto"
import { testLlmConnection } from "@/lib/llm-test"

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
  const connChanged =
    apiKey !== undefined ||
    (baseUrl !== undefined && baseUrl !== config.baseUrl) ||
    (modelName !== undefined && modelName !== config.modelName)
  if (connChanged) {
    const test = await testLlmConnection({
      baseUrl: baseUrl ?? config.baseUrl,
      apiKey: apiKey ?? decryptSecret(config.apiKeyEnc),
      modelName: modelName ?? config.modelName,
    })
    if (!test.ok) {
      return NextResponse.json(
        { error: `连接测试未通过，已取消保存：${test.message}` },
        { status: 400 },
      )
    }
  }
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
  // 已归档（已删除）的项目不算引用：归档时 llmConfigId 已被清空，
  // 这里再过滤一次做双保险，避免归档项目挡住配置删除。
  const referenced = db
    .select()
    .from(projects)
    .where(and(eq(projects.llmConfigId, configId), isNull(projects.deletedAt)))
    .get()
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
  const result = await testLlmConnection({
    baseUrl: config.baseUrl,
    apiKey: decryptSecret(config.apiKeyEnc),
    modelName: config.modelName,
  })
  return NextResponse.json(result)
}
