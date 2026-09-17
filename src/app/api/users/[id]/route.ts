import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { users } from "@/db/schema"
import { requireAdmin, AuthError, revokeUserSessions, hashPassword } from "@/lib/auth"
import { generateRandomPassword } from "@/lib/password"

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
  status: z.enum(["active", "disabled"]).optional(),
  password: z.string().min(8).max(72).optional(),
  resetPassword: z.boolean().optional(),
  confirmUsername: z.string().optional(),
})

export async function PATCH(request: Request, ctx: RouteContext<"/api/users/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const userId = Number(id)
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
  const target = db.select().from(users).where(eq(users.id, userId)).get()
  if (!target) return NextResponse.json({ error: "用户不存在" }, { status: 404 })

  const { status, password, resetPassword, confirmUsername } = parsed.data
  if (target.role === "admin" && status === "disabled") {
    const admins = db.select().from(users).where(eq(users.role, "admin")).all()
    const activeAdmins = admins.filter((a) => a.status === "active")
    if (activeAdmins.length === 1 && activeAdmins[0].id === userId) {
      return NextResponse.json({ error: "不能禁用唯一的管理员" }, { status: 400 })
    }
  }
  if (status) {
    db.update(users).set({ status }).where(eq(users.id, userId)).run()
    if (status === "disabled") revokeUserSessions(userId)
  }
  if (password) {
    db.update(users)
      .set({ passwordHash: hashPassword(password), mustChangePassword: true })
      .where(eq(users.id, userId))
      .run()
    revokeUserSessions(userId)
  }
  if (resetPassword) {
    // 服务端二次校验：确认用户名必须与目标完全一致
    if (!confirmUsername || confirmUsername !== target.username) {
      return NextResponse.json({ error: "确认用户名与目标用户不一致" }, { status: 400 })
    }
    const newPassword = generateRandomPassword()
    db.update(users)
      .set({ passwordHash: hashPassword(newPassword), mustChangePassword: true })
      .where(eq(users.id, userId))
      .run()
    revokeUserSessions(userId)
    return NextResponse.json({ ok: true, password: newPassword })
  }
  return NextResponse.json({ ok: true })
}
