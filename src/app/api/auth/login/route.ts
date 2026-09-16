import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { users } from "@/db/schema"
import { createSession, verifyPassword } from "@/lib/auth"

export async function POST(request: Request) {
  let body: { username?: string; password?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "请求体格式错误" }, { status: 400 })
  }
  const { username, password } = body
  if (!username || !password) {
    return NextResponse.json({ error: "请输入用户名和密码" }, { status: 400 })
  }
  const db = getDb()
  const user = db.select().from(users).where(eq(users.username, username)).get()
  if (!user || !verifyPassword(password, user.passwordHash)) {
    return NextResponse.json({ error: "用户名或密码错误" }, { status: 401 })
  }
  if (user.status !== "active") {
    return NextResponse.json({ error: "账号已被禁用" }, { status: 403 })
  }
  await createSession(user.id)
  return NextResponse.json({
    ok: true,
    mustChangePassword: user.mustChangePassword,
  })
}
