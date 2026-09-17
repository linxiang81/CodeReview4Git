import { NextResponse } from "next/server"
import { and, desc, eq, gte, lte, like, or, sql } from "drizzle-orm"
import { getDb } from "@/db"
import { projects, reviewRecords } from "@/db/schema"
import { requireUser, AuthError } from "@/lib/auth"

export async function GET(request: Request) {
  try {
    await requireUser()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  const url = new URL(request.url)
  const from = url.searchParams.get("from") || ""
  const to = url.searchParams.get("to") || ""
  const fromUtc = url.searchParams.get("fromUtc") || ""
  const toUtc = url.searchParams.get("toUtc") || ""
  const author = url.searchParams.get("author") || ""
  const projectId = url.searchParams.get("projectId") || ""
  const status = url.searchParams.get("status") || ""
  const limit = Math.min(Number(url.searchParams.get("limit") ?? 100), 500)

  const db = getDb()
  const validUtc = (v: string) => v && !Number.isNaN(Date.parse(v))
  const conditions = []
  if (validUtc(fromUtc)) conditions.push(gte(reviewRecords.createdAt, fromUtc))
  else if (from) conditions.push(gte(reviewRecords.createdAt, `${from}T00:00:00.000Z`))
  if (validUtc(toUtc)) conditions.push(lte(reviewRecords.createdAt, toUtc))
  else if (to) conditions.push(lte(reviewRecords.createdAt, `${to}T23:59:59.999Z`))
  if (author) {
    const pat = `%${author}%`
    const c = or(
      like(reviewRecords.mainAuthorName, pat),
      like(reviewRecords.mainAuthorEmail, pat),
      like(sql`coalesce(${reviewRecords.authorsJson}, '')`, pat),
    )
    if (c) conditions.push(c)
  }
  if (projectId) conditions.push(eq(reviewRecords.projectId, Number(projectId)))
  if (status) {
    const allowed = ["queued", "running", "success", "failed", "skipped"] as const
    const s = allowed.find((a) => a === status)
    if (s) conditions.push(eq(reviewRecords.status, s))
  }
  const rows = db
    .select()
    .from(reviewRecords)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(reviewRecords.id))
    .limit(limit)
    .all()
  return NextResponse.json({ records: rows })
}
