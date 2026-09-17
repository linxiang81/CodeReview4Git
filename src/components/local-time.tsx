"use client"

import { useSyncExternalStore } from "react"

const emptySubscribe = () => () => {}

function formatInBrowserTz(utc: string, dateOnly: boolean): string {
  const d = new Date(utc)
  if (Number.isNaN(d.getTime())) return utc
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    ...(dateOnly
      ? {}
      : { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }),
  }).formatToParts(d)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ""
  const date = `${get("year")}-${get("month")}-${get("day")}`
  if (dateOnly) return date
  return `${date} ${get("hour")}:${get("minute")}:${get("second")}`
}

export function LocalTime({ utc, dateOnly = false }: { utc: string; dateOnly?: boolean }) {
  const fallback = dateOnly ? utc.slice(0, 10) : utc.replace("T", " ").slice(0, 19)
  const hydrated = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  )

  return <span suppressHydrationWarning>{hydrated ? formatInBrowserTz(utc, dateOnly) : fallback}</span>
}
