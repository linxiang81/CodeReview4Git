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
        if (data.scheduleWarning) {
          toast.warning("自动审核状态已保存，但定时任务同步失败", {
            description: data.scheduleWarning,
          })
        } else {
          toast.success(next ? "已开启自动审核" : "已关闭自动审核（push 与定时审核均停止）")
        }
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
      aria-label="自动审核开关"
      title={enabled ? "自动审核已开启（含 push 与定时审核），点击关闭" : "自动审核已关闭（push 与定时审核均不会执行），点击开启"}
    />
  )
}
