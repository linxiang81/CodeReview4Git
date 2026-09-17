"use client"

import { useState } from "react"
import { Input } from "@/components/ui/input"

function localDayToUtcBoundary(localDate: string, endOfDay: boolean): string {
  const [y, m, d] = localDate.split("-").map(Number)
  if (!y || !m || !d) return ""
  const dt = endOfDay
    ? new Date(y, m - 1, d, 23, 59, 59, 999)
    : new Date(y, m - 1, d, 0, 0, 0, 0)
  return dt.toISOString()
}

export function DateRangeFilter({
  from,
  to,
  fromUtc,
  toUtc,
}: {
  from: string
  to: string
  fromUtc: string
  toUtc: string
}) {
  const [fromUtcValue, setFromUtcValue] = useState(fromUtc)
  const [toUtcValue, setToUtcValue] = useState(toUtc)

  return (
    <>
      <div className="space-y-1">
        <label className="text-xs text-muted-foreground" htmlFor="f-from">
          开始日期（本地时区）
        </label>
        <Input
          id="f-from"
          type="date"
          name="from"
          defaultValue={from}
          onChange={(e) => setFromUtcValue(localDayToUtcBoundary(e.target.value, false))}
          className="h-9 w-40"
        />
      </div>
      <div className="space-y-1">
        <label className="text-xs text-muted-foreground" htmlFor="f-to">
          结束日期（本地时区）
        </label>
        <Input
          id="f-to"
          type="date"
          name="to"
          defaultValue={to}
          onChange={(e) => setToUtcValue(localDayToUtcBoundary(e.target.value, true))}
          className="h-9 w-40"
        />
      </div>
      <input type="hidden" name="fromUtc" value={fromUtcValue} />
      <input type="hidden" name="toUtc" value={toUtcValue} />
    </>
  )
}
