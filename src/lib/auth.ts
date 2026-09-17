import { cookies } from "next/headers"
import crypto from "node:crypto"
import bcrypt from "bcryptjs"
import { and, eq, gt } from "drizzle-orm"
import { getDb } from "@/db"
import { sessions, users } from "@/db/schema"

export const SESSION_COOKIE = "cr4g_session"
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000

export type SessionUser = {
  id: number
  username: string
  displayName: string
  email: string | null
  role: "admin" | "user"
  mustChangePassword: boolean
}

export function hashPassword(plain: string): string {
  return bcrypt.hashSync(plain, 10)
}

export function verifyPassword(plain: string, hash: string): boolean {
  return bcrypt.compareSync(plain, hash)
}

export function nowIso(): string {
  return new Date().toISOString()
}

export async function createSession(userId: number): Promise<string> {
  const db = getDb()
  const id = crypto.randomBytes(32).toString("hex")
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString()
  db.insert(sessions).values({ id, userId, expiresAt, createdAt: nowIso() }).run()
  const jar = await cookies()
  jar.set(SESSION_COOKIE, id, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  })
  return id
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const jar = await cookies()
  const sid = jar.get(SESSION_COOKIE)?.value
  if (!sid) return null
  const db = getDb()
  const row = db
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      email: users.email,
      role: users.role,
      status: users.status,
      mustChangePassword: users.mustChangePassword,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.id, sid), gt(sessions.expiresAt, nowIso())))
    .get()
  if (!row) return null
  if (row.status !== "active") return null
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    email: row.email,
    role: row.role,
    mustChangePassword: row.mustChangePassword,
  }
}

export async function destroyCurrentSession(): Promise<void> {
  const jar = await cookies()
  const sid = jar.get(SESSION_COOKIE)?.value
  if (sid) {
    const db = getDb()
    db.delete(sessions).where(eq(sessions.id, sid)).run()
  }
  jar.delete(SESSION_COOKIE)
}

export function revokeUserSessions(userId: number): void {
  const db = getDb()
  // drizzle better-sqlite3 语句为惰性构建，必须显式 .run() 才会执行
  db.delete(sessions).where(eq(sessions.userId, userId)).run()
}

export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser()
  if (!user) throw new AuthError("未登录", 401)
  return user
}

export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser()
  if (user.role !== "admin") throw new AuthError("需要管理员权限", 403)
  return user
}

export class AuthError extends Error {
  status: number
  constructor(message: string, status = 401) {
    super(message)
    this.status = status
  }
}
