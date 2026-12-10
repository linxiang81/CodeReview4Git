"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Loader2, MoreHorizontal } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

export function ProjectRowMenu({ projectId }: { projectId: number }) {
  const router = useRouter()
  const [loading, setLoading] = useState<string | null>(null)

  async function act(action: string, label: string) {
    setLoading(action)
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      })
      const data = await res.json()
      if (res.ok && data.ok !== false) {
        toast.success(`${label}成功`, { description: data.message ?? undefined })
        if (action === "fetch") router.refresh()
      } else {
        toast.error(`${label}失败`, { description: data.message ?? data.error ?? undefined })
      }
    } finally {
      setLoading(null)
    }
  }

  async function remove() {
    if (
      !confirm(
        "删除项目将清理本地克隆目录与凭据、注销平台 webhook；历史审核记录与报告保留。确定？",
      )
    )
      return
    setLoading("delete")
    try {
      const res = await fetch(`/api/projects/${projectId}`, { method: "DELETE" })
      const data = await res.json().catch(() => ({}))
      if (res.ok && data.ok !== false) {
        toast.success("删除成功", { description: data.warning ?? undefined })
        router.refresh()
      } else {
        toast.error("删除失败", { description: data.error ?? undefined })
      }
    } finally {
      setLoading(null)
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8"
          disabled={!!loading}
          aria-label="更多操作"
          title="更多操作"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <MoreHorizontal className="h-4 w-4" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => act("test-connection", "测试连接")} disabled={!!loading}>
          测试连接
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => act("fetch", "同步")} disabled={!!loading}>
          同步
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className="text-destructive focus:bg-destructive/10 focus:text-destructive"
          onClick={remove}
          disabled={!!loading}
        >
          删除
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
