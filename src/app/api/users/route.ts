import { NextResponse } from "next/server"
import { asc, eq } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { users } from "@/db/schema"
import { requireAdmin, AuthError, hashPassword, nowIso } from "@/lib/auth"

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
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      email: users.email,
      role: users.role,
      status: users.status,
      mustChangePassword: users.mustChangePassword,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(asc(users.id))
    .all()
  return NextResponse.json({ users: rows })
}

const createSchema = z.object({
  username: z.string().min(2).max(32).regex(/^[a-zA-Z0-9_.-]+$/, "用户名仅限字母数字及 _ . -"),
  displayName: z.string().min(1).max(64),
  email: z.string().email().optional().nullable(),
  password: z.string().min(8).max(72),
  role: z.enum(["admin", "user"]).default("user"),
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
  const { username, displayName, email, password, role } = parsed.data
  const db = getDb()
  const exists = db.select().from(users).where(eq(users.username, username)).get()
  if (exists) {
    return NextResponse.json({ error: "用户名已存在" }, { status: 409 })
  }
  const result = db
    .insert(users)
    .values({
      username,
      displayName,
      email: email ?? null,
      passwordHash: hashPassword(password),
      role,
      status: "active",
      mustChangePassword: true,
      createdAt: nowIso(),
    })
    .run()
  return NextResponse.json({ ok: true, id: Number(result.lastInsertRowid) })
}
