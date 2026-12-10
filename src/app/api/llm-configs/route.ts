import { NextResponse } from "next/server"
import { asc, isNull } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { llmConfigs, projects } from "@/db/schema"
import { requireAdmin, AuthError, nowIso } from "@/lib/auth"
import { encryptSecret } from "@/lib/crypto"
import { testLlmConnection } from "@/lib/llm-test"

export async function GET() {
  try {
    await requireAdmin()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  const db = getDb()
  const rows = db
    .select({
      id: llmConfigs.id,
      name: llmConfigs.name,
      baseUrl: llmConfigs.baseUrl,
      modelName: llmConfigs.modelName,
      enabled: llmConfigs.enabled,
      createdAt: llmConfigs.createdAt,
    })
    .from(llmConfigs)
    .orderBy(asc(llmConfigs.id))
    .all()
  const usedIds = new Set(
    db
      .select({ id: projects.llmConfigId })
      .from(projects)
      .where(isNull(projects.deletedAt))
      .all()
      .map((p) => p.id),
  )
  return NextResponse.json({
    llmConfigs: rows.map((r) => ({ ...r, inUse: usedIds.has(r.id) })),
  })
}

const createSchema = z.object({
  name: z.string().min(1).max(64),
  baseUrl: z.string().url(),
  apiKey: z.string().min(1).max(256),
  modelName: z.string().min(1).max(128),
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
  const { name, baseUrl, apiKey, modelName, enabled } = parsed.data
  const test = await testLlmConnection({ baseUrl, apiKey, modelName })
  if (!test.ok) {
    return NextResponse.json(
      { error: `连接测试未通过，已取消创建：${test.message}` },
      { status: 400 },
    )
  }
  const db = getDb()
  const result = db
    .insert(llmConfigs)
    .values({
      name,
      baseUrl,
      apiKeyEnc: encryptSecret(apiKey),
      modelName,
      enabled,
      createdAt: nowIso(),
    })
    .run()
  return NextResponse.json({ ok: true, id: Number(result.lastInsertRowid) })
}
