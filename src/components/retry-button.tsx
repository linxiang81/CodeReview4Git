"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"

export function RetryButton({
  recordId,
  refreshOnSuccess,
}: {
  recordId: number
  refreshOnSuccess?: boolean
}) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)

  return (
    <Button
      size="sm"
      disabled={loading}
      onClick={async () => {
        setLoading(true)
        try {
          const res = await fetch(`/api/reviews/${recordId}`, { method: "POST" })
          const data = await res.json()
          if (!res.ok) alert(data.error ?? "重试失败")
          else if (refreshOnSuccess) router.refresh()
          else router.push(`/reviews/${data.recordId}`)
        } catch {
          alert("重试失败")
        } finally {
          setLoading(false)
        }
      }}
    >
      {loading ? "重试中…" : "重试"}
    </Button>
  )
}
