"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import type { ReportMode } from "@/lib/report-range"

export function PushReportButton({ mode, start, end }: { mode: ReportMode; start: string; end: string }) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  return (
    <Button
      size="sm"
      disabled={loading}
      onClick={async () => {
        setLoading(true)
        try {
          const res = await fetch("/api/reports/notify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mode, start, end }),
          })
          if (res.ok) router.refresh()
          else {
            const data = await res.json()
            alert(data.error ?? "推送失败")
          }
        } finally {
          setLoading(false)
        }
      }}
    >
      {loading ? "推送中…" : "推送本期报告通知"}
    </Button>
  )
}
