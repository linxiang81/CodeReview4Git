"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import {
  NotifyConfigMultiSelect,
  type NotifyConfigOption,
} from "@/components/notify-config-multi-select"

export type RestoreProjectInfo = {
  id: number
  name: string
  platform: string
  apiBaseUrl: string | null
  defaultBranch: string | null
  /** 归档时的连接名快照：连接可能已被删除，靠它提示用户「原来用的是哪条」 */
  archivedConnectionName: string | null
}

/** 可选的 Git 连接 */
export type RestoreConnectionOption = {
  id: number
  name: string
  enabled: boolean
}

export type LlmOption = { id: number; name: string; modelName: string }

/**
 * 恢复已删除（归档）的项目。
 *
 * 归档时 Git 连接已解绑，所以恢复必须重新选择一条连接。
 * 恢复后：重新克隆到原 slug 目录、重新注册平台 webhook、重新 fetch 一次。
 */
export function RestoreProjectDialog({
  project,
  llmOptions,
  notifyOptions,
  connections,
}: {
  project: RestoreProjectInfo
  llmOptions: LlmOption[]
  notifyOptions: NotifyConfigOption[]
  connections: RestoreConnectionOption[]
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [connectionId, setConnectionId] = useState("")
  const [llmConfigId, setLlmConfigId] = useState("")
  const [selectedNotifyIds, setSelectedNotifyIds] = useState<number[]>([])

  async function submit() {
    if (!connectionId) {
      setError("请选择 Git 连接")
      return
    }
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/projects/${project.id}/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          gitConnectionId: Number(connectionId),
          llmConfigId: llmConfigId ? Number(llmConfigId) : null,
          notifyConfigIds: selectedNotifyIds,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || data.ok === false) {
        setError(data.error ?? "恢复失败")
        return
      }
      const warnings = [
        data.webhookRegistered ? null : "webhook 未注册成功，可在项目菜单里手动重注册",
        data.scheduleWarning ? `定时任务同步失败：${data.scheduleWarning}` : null,
      ].filter(Boolean)
      toast.success(data.message ?? "恢复成功", {
        description: warnings.length > 0 ? warnings.join("；") : undefined,
      })
      setOpen(false)
      router.refresh()
    } catch {
      setError("恢复失败")
    } finally {
      setLoading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          恢复
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>恢复项目 - {project.name}</DialogTitle>
          <DialogDescription>
            项目已删除但历史审核记录保留。恢复需重新选择 Git 连接，并会重新克隆仓库、注册 webhook。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="rp-conn">Git 连接</Label>
            <select
              id="rp-conn"
              value={connectionId}
              onChange={(e) => setConnectionId(e.target.value)}
              className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
            >
              <option value="">（请选择）</option>
              {connections.map((c) => (
                <option key={c.id} value={String(c.id)}>
                  {c.name}
                  {c.enabled ? "" : "（已停用）"}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">
              归档时连接已解绑，请重新选择一条连接（登录信息在「Git 连接」页面维护）。
            </p>
            {project.archivedConnectionName ? (
              <p className="text-xs text-muted-foreground">
                归档前使用的是
                <span className="font-medium text-foreground">
                  {project.archivedConnectionName}
                </span>
                （平台：{project.platform}
                {project.archivedConnectionName &&
                !connections.some((c) => c.name === project.archivedConnectionName) &&
                "，该连接已删除"}
                ）。请选择同一平台的连接，否则 webhook 会注册到错误的平台。
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                原连接信息未记录（升级前归档的项目没有此信息）。项目原平台为
                {project.platform}
                ，请选择同一平台的连接。
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor="rp-llm">审核用 LLM 配置</Label>
            <select
              id="rp-llm"
              value={llmConfigId}
              onChange={(e) => setLlmConfigId(e.target.value)}
              className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
            >
              <option value="">未配置</option>
              {llmOptions.map((o) => (
                <option key={o.id} value={String(o.id)}>
                  {o.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label>通知配置</Label>
            <NotifyConfigMultiSelect
              options={notifyOptions}
              value={selectedNotifyIds}
              onChange={setSelectedNotifyIds}
              idPrefix={`restore-${project.id}`}
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
        <DialogFooter>
          <Button onClick={submit} disabled={loading}>
            {loading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                恢复中…
              </>
            ) : (
              "恢复项目"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
