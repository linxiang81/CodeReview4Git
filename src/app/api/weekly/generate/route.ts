import { NextResponse } from "next/server"
import { requireAdmin, AuthError } from "@/lib/auth"
import { generateWeeklyReport } from "@/lib/weekly"

export async function POST(request: Request) {
  try {
    await requireAdmin()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  const report = await generateWeeklyReport(new Date())
  return NextResponse.json({ ok: true, report })
}
