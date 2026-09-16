"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"

export function ProjectActionButtons({ projectId }: { projectId: number }) {
  const router = useRouter()
  const [loading, setLoading] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  async function act(action: string) {
    setLoading(action)
    setMsg(null)
    try {
      const res = await fetch(`/api/projects/${projectId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      })
      const data = await res.json()
      setMsg(`${data.ok ? "✓" : "✗"} ${data.message ?? data.error ?? ""}`.trim())
      if (action === "fetch" && data.ok) router.refresh()
    } finally {
      setLoading(null)
    }
  }

  async function remove() {
    if (!confirm("删除项目将同时删除本地克隆目录与审核记录，确定？")) return
    setLoading("delete")
    try {
      const res = await fetch(`/api/projects/${projectId}`, { method: "DELETE" })
      if (res.ok) router.refresh()
      else {
        const data = await res.json()
        alert(data.error ?? "删除失败")
      }
    } finally {
      setLoading(null)
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" disabled={!!loading} onClick={() => act("test-connection")}>
          {loading === "test-connection" ? "测试中…" : "测试连接"}
        </Button>
        <Button variant="outline" size="sm" disabled={!!loading} onClick={() => act("fetch")}>
          {loading === "fetch" ? "同步中…" : "同步"}
        </Button>
        <Button variant="destructive" size="sm" disabled={!!loading} onClick={remove}>
          {loading === "delete" ? "删除中…" : "删除"}
        </Button>
      </div>
      {msg && <span className="max-w-xs truncate text-xs text-muted-foreground" title={msg}>{msg}</span>}
    </div>
  )
}
