"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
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

type LlmOption = { id: number; name: string; modelName: string }

export type EditableProject = {
  id: number
  name: string
  gitUrl: string
  platform: string
  apiBaseUrl: string | null
  defaultBranch: string | null
  authType: string
  llmConfigId: number | null
  status: string
  webhookPlatformId: number | null
}

const selectClass = "h-9 rounded-md border border-input bg-transparent px-3 text-sm"

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3 rounded-md border p-3">
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      {children}
    </div>
  )
}

export function EditProjectButton({
  project,
  llmOptions,
}: {
  project: EditableProject
  llmOptions: LlmOption[]
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  const [platform, setPlatform] = useState(project.platform)
  const [apiBaseUrl, setApiBaseUrl] = useState(project.apiBaseUrl ?? "")
  const [defaultBranch, setDefaultBranch] = useState(project.defaultBranch ?? "")
  const [authType, setAuthType] = useState(project.authType)
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [sshKey, setSshKey] = useState("")
  const [llmConfigId, setLlmConfigId] = useState(
    project.llmConfigId ? String(project.llmConfigId) : "",
  )
  const [status, setStatus] = useState(project.status)

  const [hookLoading, setHookLoading] = useState(false)
  const [hookRegistered, setHookRegistered] = useState<boolean | null>(null)
  const [hookCallbackUrl, setHookCallbackUrl] = useState("")
  const [copied, setCopied] = useState(false)

  function handleOpenChange(next: boolean) {
    setOpen(next)
    if (next) {
      setCopied(false)
      setError(null)
      setMessage(null)
    }
  }

  useEffect(() => {
    if (!open) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(`/api/projects/${project.id}/webhook`)
        if (!cancelled && res.ok) {
          const data = await res.json()
          setHookRegistered(!!data.registered)
          setHookCallbackUrl(data.callbackUrl ?? "")
        }
      } catch {
        // 忽略加载失败，展示为未知状态
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open, project.id])

  async function refreshHook() {
    try {
      const res = await fetch(`/api/projects/${project.id}/webhook`)
      if (res.ok) {
        const data = await res.json()
        setHookRegistered(!!data.registered)
        setHookCallbackUrl(data.callbackUrl ?? "")
      }
    } catch {
      // 忽略
    }
  }

  async function hookAction(action: "register" | "unregister") {
    setHookLoading(true)
    setError(null)
    setMessage(null)
    try {
      const res = await fetch(`/api/projects/${project.id}/webhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      })
      const data = await res.json()
      if (res.ok && data.ok !== false) {
        setMessage(action === "register" ? "webhook 已注册" : "webhook 已注销")
        router.refresh()
      } else {
        setError(data.message ?? data.error ?? "webhook 操作失败")
      }
    } finally {
      setHookLoading(false)
    }
    await refreshHook()
  }

  async function copyCallback() {
    try {
      await navigator.clipboard.writeText(hookCallbackUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setError("复制失败，请手动选择复制")
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    setMessage(null)
    try {
      const res = await fetch(`/api/projects/${project.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform,
          apiBaseUrl: apiBaseUrl || null,
          defaultBranch: defaultBranch || null,
          authType,
          ...(authType === "https" && username ? { username } : {}),
          ...(authType === "https" && password ? { password } : {}),
          ...(authType === "ssh" && sshKey ? { sshKey } : {}),
          llmConfigId: llmConfigId ? Number(llmConfigId) : null,
          status,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "保存失败")
        return
      }
      setMessage("已保存")
      router.refresh()
    } finally {
      setLoading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          编辑
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>编辑项目 - {project.name}</DialogTitle>
          <DialogDescription>
            名称与仓库地址创建后锁定，如需修改请删除项目后重建
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <Section title="基本信息">
            <div className="space-y-2">
              <Label htmlFor="ep-name">名称（只读）</Label>
              <Input id="ep-name" value={project.name} disabled />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ep-git-url">仓库地址（只读）</Label>
              <Input id="ep-git-url" value={project.gitUrl} disabled className="font-mono text-xs" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="ep-platform">平台</Label>
                <select
                  id="ep-platform"
                  value={platform}
                  onChange={(e) => setPlatform(e.target.value)}
                  className={selectClass}
                >
                  <option value="gitea">gitea</option>
                  <option value="gitlab">gitlab</option>
                  <option value="github">github</option>
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="ep-default-branch">默认分支</Label>
                <Input
                  id="ep-default-branch"
                  value={defaultBranch}
                  onChange={(e) => setDefaultBranch(e.target.value)}
                  placeholder="如 main"
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="ep-api-base">API 地址</Label>
              <Input
                id="ep-api-base"
                value={apiBaseUrl}
                onChange={(e) => setApiBaseUrl(e.target.value)}
                placeholder="如 https://git.example.com"
              />
            </div>
          </Section>
          <Section title="认证">
            <div className="space-y-2">
              <Label htmlFor="ep-auth-type">认证方式</Label>
              <select
                id="ep-auth-type"
                value={authType}
                onChange={(e) => setAuthType(e.target.value)}
                className={selectClass}
              >
                <option value="https">https</option>
                <option value="ssh">ssh</option>
              </select>
            </div>
            {authType === "https" ? (
              <>
                <div className="space-y-2">
                  <Label htmlFor="ep-username">用户名（留空保持不变）</Label>
                  <Input
                    id="ep-username"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    autoComplete="off"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="ep-password">密码 / 访问令牌（留空保持不变）</Label>
                  <Input
                    id="ep-password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                  />
                </div>
              </>
            ) : (
              <div className="space-y-2">
                <Label htmlFor="ep-ssh-key">SSH 私钥（留空保持不变）</Label>
                <Textarea
                  id="ep-ssh-key"
                  value={sshKey}
                  onChange={(e) => setSshKey(e.target.value)}
                  rows={4}
                  className="font-mono text-xs"
                />
              </div>
            )}
          </Section>
          <Section title="审核">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="ep-llm">LLM 配置</Label>
                <select
                  id="ep-llm"
                  value={llmConfigId}
                  onChange={(e) => setLlmConfigId(e.target.value)}
                  className={selectClass}
                >
                  <option value="">（未配置）</option>
                  {llmOptions.map((l) => (
                    <option key={l.id} value={String(l.id)}>
                      {l.name}（{l.modelName}）
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="ep-status">启用状态</Label>
                <select
                  id="ep-status"
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  className={selectClass}
                >
                  <option value="active">启用</option>
                  <option value="disabled">停用</option>
                </select>
              </div>
            </div>
          </Section>
          <Section title="Webhook 管理">
            <div className="space-y-2">
              <Label htmlFor="ep-hook-url">回调地址（含真实 secret，仅管理员可见）</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="ep-hook-url"
                  value={hookCallbackUrl}
                  readOnly
                  className="font-mono text-xs"
                  placeholder={hookRegistered === null ? "加载中…" : "（未生成 secret）"}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!hookCallbackUrl}
                  onClick={copyCallback}
                >
                  {copied ? "已复制" : "复制"}
                </Button>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">注册状态</span>
                {hookRegistered === null ? (
                  <Badge variant="outline">未知</Badge>
                ) : hookRegistered ? (
                  <Badge variant="default">已注册</Badge>
                ) : (
                  <Badge variant="secondary">未注册</Badge>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={hookLoading}
                  onClick={() => hookAction("register")}
                >
                  {hookLoading ? "处理中…" : "重注册"}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={hookLoading || !hookRegistered}
                  onClick={() => hookAction("unregister")}
                >
                  注销
                </Button>
              </div>
            </div>
          </Section>
          {error && <p className="text-sm text-destructive">{error}</p>}
          {message && <p className="text-sm text-primary">{message}</p>}
          <DialogFooter>
            <Button type="submit" disabled={loading}>
              {loading ? "保存中…" : "保存"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
