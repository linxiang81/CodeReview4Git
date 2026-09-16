import crypto from "node:crypto"
import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { users } from "@/db/schema"
import { hashPassword, nowIso } from "@/lib/auth"

export function ensureAdminUser(): void {
  const db = getDb()
  const existing = db.select().from(users).where(eq(users.role, "admin")).get()
  if (existing) return
  const username = "admin"
  const password = crypto.randomBytes(9).toString("base64url")
  db.insert(users)
    .values({
      username,
      displayName: "管理员",
      email: null,
      passwordHash: hashPassword(password),
      role: "admin",
      status: "active",
      mustChangePassword: true,
      createdAt: nowIso(),
    })
    .run()
  console.log("=====================================================")
  console.log("  初始管理员账号已创建（首次登录必须修改密码）")
  console.log(`  用户名: ${username}`)
  console.log(`  密码:   ${password}`)
  console.log("  请立即登录并修改密码。")
  console.log("=====================================================")
}
