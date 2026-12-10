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
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  NotifyConfigMultiSelect,
  type NotifyConfigOption,
} from "@/components/notify-config-multi-select"

export type RestoreProjectInfo = {
  id: number
  name: string
  /** https | ssh —— 决定填密码还是填私钥 */
  authType: string
  platform: string
  apiBaseUrl: string | null
  defaultBranch: string | null
}

export type LlmOption = { id: number; name: string; modelName: string }

/**
 * 恢复已删除（归档）的项目。
 *
 * 归档时凭据已被清空，所以恢复必须重新提供凭据。
 * 恢复后：重新克隆到原 slug 目录、重新注册平台 webhook、重新 fetch 一次。
 */
export function RestoreProjectDialog({
  project,
  llmOptions,
  notifyOptions,
}: {
  project: RestoreProjectInfo
  llmOptions: LlmOption[]
  notifyOptions: NotifyConfigOption[]
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const isSsh = project.authType === "ssh"
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [sshKey, setSshKey] = useState("")
  const [llmConfigId, setLlmConfigId] = useState("")
  const [selectedNotifyIds, setSelectedNotifyIds] = useState<number[]>([])

  async function submit() {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/projects/${project.id}/restore`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: isSsh ? null : username || null,
          password: isSsh ? null : password || null,
          sshKey: isSsh ? sshKey : null,
          llmConfigId: llmConfigId ? Number(llmConfigId) : null,
          notifyConfigIds: selectedNotifyIds,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || data.ok === false) {
        setError(data.error ?? "恢复失败")
        return
      }
      toast.success(data.message ?? "恢复成功", {
        description: data.webhookRegistered ? undefined : "webhook 未注册成功，可在项目菜单里手动重注册",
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
            项目已删除但历史审核记录保留。恢复需重新填写凭据，并会重新克隆仓库、注册 webhook。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          {isSsh ? (
            <div className="space-y-2">
              <Label htmlFor="rp-key">SSH 私钥</Label>
              <Textarea
                id="rp-key"
                rows={4}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                value={sshKey}
                onChange={(e) => setSshKey(e.target.value)}
                className="font-mono text-xs"
              />
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <Label htmlFor="rp-user">用户名（可选）</Label>
                <Input
                  id="rp-user"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="off"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="rp-pass">密码 / Access Token</Label>
                <Input
                  id="rp-pass"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="new-password"
                />
              </div>
            </>
          )}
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