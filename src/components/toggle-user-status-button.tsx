"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"

export function ToggleUserStatusButton({
  userId,
  status,
  disabled,
}: {
  userId: number
  status: string
  disabled?: boolean
}) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const next = status === "active" ? "disabled" : "active"

  async function toggle() {
    setLoading(true)
    try {
      const res = await fetch(`/api/users/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next }),
      })
      if (res.ok) router.refresh()
      else {
        const data = await res.json()
        alert(data.error ?? "操作失败")
      }
    } finally {
      setLoading(false)
    }
  }

  return (
    <Button
      variant={next === "active" ? "outline" : "destructive"}
      size="sm"
      onClick={toggle}
      disabled={loading || disabled}
    >
      {next === "active" ? "启用" : "禁用"}
    </Button>
  )
}
