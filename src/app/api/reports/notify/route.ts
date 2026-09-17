import { NextResponse } from "next/server"
import { requireAdmin, AuthError } from "@/lib/auth"
import { isRangeError, parseCustomRange, type ReportMode } from "@/lib/report-range"
import { pushRangeNotification } from "@/lib/reports"

function parseMode(raw: unknown): ReportMode {
  return raw === "week" || raw === "month" || raw === "custom" ? raw : "custom"
}

export async function POST(request: Request) {
  try {
    await requireAdmin()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  let body: { mode?: unknown; start?: string; end?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "请求体格式错误" }, { status: 400 })
  }
  const parsed = parseCustomRange(body.start, body.end)
  if (isRangeError(parsed)) {
    return NextResponse.json({ error: parsed.error }, { status: 400 })
  }
  const report = await pushRangeNotification({
    mode: parseMode(body.mode),
    start: parsed.start,
    endExclusive: parsed.endExclusive,
  })
  return NextResponse.json({ ok: true, report })
}
