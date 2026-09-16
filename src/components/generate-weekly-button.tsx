"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"

export function GenerateWeeklyButton() {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  return (
    <Button
      size="sm"
      disabled={loading}
      onClick={async () => {
        setLoading(true)
        try {
          const res = await fetch("/api/weekly/generate", { method: "POST" })
          if (res.ok) router.refresh()
          else {
            const data = await res.json()
            alert(data.error ?? "生成失败")
          }
        } finally {
          setLoading(false)
        }
      }}
    >
      {loading ? "生成中…" : "立即生成本周周报"}
    </Button>
  )
}
