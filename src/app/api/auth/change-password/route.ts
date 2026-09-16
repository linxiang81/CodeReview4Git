import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { users } from "@/db/schema"
import { getSessionUser, hashPassword, verifyPassword, revokeUserSessions } from "@/lib/auth"

export async function POST(request: Request) {
  const me = await getSessionUser()
  if (!me) return NextResponse.json({ error: "未登录" }, { status: 401 })
  let body: { currentPassword?: string; newPassword?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "请求体格式错误" }, { status: 400 })
  }
  const { currentPassword, newPassword } = body
  if (!currentPassword || !newPassword) {
    return NextResponse.json({ error: "缺少参数" }, { status: 400 })
  }
  if (newPassword.length < 8) {
    return NextResponse.json({ error: "新密码至少 8 位" }, { status: 400 })
  }
  const db = getDb()
  const user = db.select().from(users).where(eq(users.id, me.id)).get()
  if (!user || !verifyPassword(currentPassword, user.passwordHash)) {
    return NextResponse.json({ error: "当前密码错误" }, { status: 400 })
  }
  db.update(users)
    .set({ passwordHash: hashPassword(newPassword), mustChangePassword: false })
    .where(eq(users.id, me.id))
    .run()
  return NextResponse.json({ ok: true })
}

export async function GET() {
  const me = await getSessionUser()
  if (!me) return NextResponse.json({ error: "未登录" }, { status: 401 })
  return NextResponse.json({ mustChangePassword: me.mustChangePassword })
}
