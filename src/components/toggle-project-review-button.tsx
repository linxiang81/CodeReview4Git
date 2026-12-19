"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Switch } from "@/components/ui/switch"

export function ToggleProjectReviewButton({
  projectId,
  enabled,
}: {
  projectId: number
  enabled: boolean
}) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)

  async function toggle(next: boolean) {
    setLoading(true)
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ codeReviewEnabled: next }),
      })
      const data = await res.json()
      if (res.ok) {
        toast.success(next ? "已开启代码审核" : "已关闭代码审核")
        router.refresh()
      } else {
        toast.error(data.error ?? "操作失败")
      }
    } catch {
      toast.error("操作失败，请稍后重试")
    } finally {
      setLoading(false)
    }
  }

  return (
    <Switch
      checked={enabled}
      disabled={loading}
      onCheckedChange={toggle}
      aria-label="代码审核开关"
      title={enabled ? "代码审核已开启，点击关闭" : "代码审核已关闭，点击开启"}
    />
  )
}
