"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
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
import { Switch } from "@/components/ui/switch"

const PLATFORMS = [
  { value: "gitea", label: "gitea" },
  { value: "gitlab", label: "gitlab" },
  { value: "github", label: "github" },
] as const

type Platform = (typeof PLATFORMS)[number]["value"]

export function PlatformPicker({
  value,
  onChange,
  idPrefix,
  disabled,
}: {
  value: Platform
  onChange: (p: Platform) => void
  idPrefix: string
  disabled?: boolean
}) {
  return (
    <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="Git 平台">
      {PLATFORMS.map((p) => (
        <button
          key={p.value}
          type="button"
          id={`${idPrefix}-${p.value}`}
          disabled={disabled}
          onClick={() => onChange(p.value)}
          className={`rounded px-3 py-1 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            value === p.value
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {p.label}
        </button>
      ))}
    </div>
  )
}

export function CreateGitConnectionButton() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [platform, setPlatform] = useState<Platform>("gitea")
  const [apiBaseUrl, setApiBaseUrl] = useState("")
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [verifyUrl, setVerifyUrl] = useState("")
  const [enabled, setEnabled] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  function handleOpenChange(next: boolean) {
    if (next) {
      setName("")
      setPlatform("gitea")
      setApiBaseUrl("")
      setUsername("")
      setPassword("")
      setVerifyUrl("")
      setEnabled(true)
      setError(null)
    }
    setOpen(next)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    try {
      const res = await fetch("/api/git-connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          platform,
          apiBaseUrl,
          username: username || null,
          password,
          verifyUrl,
          enabled,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "创建失败")
        return
      }
      setOpen(false)
      toast.success("Git 连接已创建")
      // 平台 API 验据未通过但不致命（多半是账号密码型凭据）→ 提示但不阻断
      if (data.warning) {
        toast.warning("连接已创建，但平台 API 验证未通过", { description: data.warning })
      }
      router.refresh()
    } catch (err) {
      console.error("[git-connection] 创建失败", err)
      setError("网络错误，请稍后重试")
    } finally {
      setLoading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button>新建 Git 连接</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>新建 Git 连接</DialogTitle>
          <DialogDescription>
            一条连接 = 一个 Git 平台实例 + 一套登录凭据，可被多个项目复用。
            保存前会用「验证用仓库地址」实测一次连通性，不通则不保存。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="gc-name">名称</Label>
            <Input
              id="gc-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：研发 Gitea"
              required
            />
          </div>
          <div className="space-y-2">
            <Label>平台</Label>
            <PlatformPicker value={platform} onChange={setPlatform} idPrefix="gc-create-platform" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="gc-api">平台 API 地址</Label>
            <Input
              id="gc-api"
              value={apiBaseUrl}
              onChange={(e) => setApiBaseUrl(e.target.value)}
              placeholder="例如 http://localhost:3033（GitHub 云端填 https://api.github.com）"
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="gc-user">用户名（可选）</Label>
            <Input
              id="gc-user"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="off"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="gc-pass">密码 / Access Token</Label>
            <Input
              id="gc-pass"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="gc-verify">验证用仓库地址（不保存）</Label>
            <Input
              id="gc-verify"
              value={verifyUrl}
              onChange={(e) => setVerifyUrl(e.target.value)}
              placeholder="https://host/owner/repo.git"
              className="font-mono text-xs"
              required
            />
            <p className="text-xs text-muted-foreground">
              用上面的凭据对它执行一次 ls-remote，验证通过才会保存这条连接。
            </p>
          </div>
          <div className="flex h-9 items-center justify-between">
            <Label htmlFor="gc-enabled">启用</Label>
            <Switch id="gc-enabled" checked={enabled} onCheckedChange={setEnabled} />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="submit" disabled={loading}>
              {loading ? "验证并创建中…" : "验证并创建"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export type EditableGitConnection = {
  id: number
  name: string
  platform: Platform
  apiBaseUrl: string
  username: string | null
  passwordPreview: string
  enabled: boolean
}

/**
 * 编辑连接：只允许改登录信息（用户名 / 凭据）与名称、启用状态。
 * 平台与 API 地址只读——它们是连接身份的一部分。
 */
export function EditGitConnectionButton({ connection }: { connection: EditableGitConnection }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(connection.name)
  const [apiBaseUrl, setApiBaseUrl] = useState(connection.apiBaseUrl)
  const [username, setUsername] = useState(connection.username ?? "")
  const [password, setPassword] = useState("")
  const [verifyUrl, setVerifyUrl] = useState("")
  const [enabled, setEnabled] = useState(connection.enabled)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  function handleOpenChange(next: boolean) {
    if (next) {
      setName(connection.name)
      setApiBaseUrl(connection.apiBaseUrl)
      setUsername(connection.username ?? "")
      setPassword("")
      setVerifyUrl("")
      setEnabled(connection.enabled)
      setError(null)
    }
    setOpen(next)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/git-connections/${connection.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          apiBaseUrl,
          username: username || null,
          ...(password ? { password, verifyUrl } : {}),
          enabled,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "保存失败")
        return
      }
      setOpen(false)
      toast.success("Git 连接已保存")
      // 改 API 地址不回写已有项目（项目各存自己的副本）——必须提示，否则用户以为改了就生效
      if (data.apiBaseUrlChanged && data.affectedProjectCount > 0) {
        toast.warning("地址修改仅对新项目生效", {
          description: `已有 ${data.affectedProjectCount} 个项目仍用原地址：${(data.affectedProjects || []).join("、")}`,
        })
      }
      router.refresh()
    } catch (err) {
      console.error("[git-connection] 保存失败", err)
      setError("网络错误，请稍后重试")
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
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>编辑 Git 连接 - {connection.name}</DialogTitle>
          <DialogDescription>
            平台创建后不可修改（它决定 webhook 的格式与签名方式）。
            凭据加密存储、不回显；留空表示保持不变。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor={`gc-edit-name-${connection.id}`}>名称</Label>
            <Input
              id={`gc-edit-name-${connection.id}`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <Label>平台</Label>
            <div className="rounded-md border p-2 text-sm text-muted-foreground">
              {connection.platform}
            </div>
          </div>
          <div className="space-y-2">
            <Label htmlFor={`gc-edit-api-${connection.id}`}>平台 API 地址</Label>
            <Input
              id={`gc-edit-api-${connection.id}`}
              value={apiBaseUrl}
              onChange={(e) => setApiBaseUrl(e.target.value)}
              placeholder="例如 http://localhost:3033（GitHub 云端填 https://api.github.com）"
            />
            <p className="text-xs text-muted-foreground">
              填错时改这里即可（子路径部署需填到子路径，如 http://host:3033/gitea）。
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor={`gc-edit-user-${connection.id}`}>用户名（可选）</Label>
            <Input
              id={`gc-edit-user-${connection.id}`}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="off"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`gc-edit-pass-${connection.id}`}>
              密码 / Access Token（留空保持不变，当前 {connection.passwordPreview}）
            </Label>
            <Input
              id={`gc-edit-pass-${connection.id}`}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`gc-edit-verify-${connection.id}`}>
              验证用仓库地址（改了凭据时必填，不保存）
            </Label>
            <Input
              id={`gc-edit-verify-${connection.id}`}
              value={verifyUrl}
              onChange={(e) => setVerifyUrl(e.target.value)}
              placeholder="https://host/owner/repo.git"
              className="font-mono text-xs"
            />
          </div>
          <div className="flex h-9 items-center justify-between">
            <Label htmlFor={`gc-edit-enabled-${connection.id}`}>
              启用（停用后引用它的项目不执行新审核）
            </Label>
            <Switch
              id={`gc-edit-enabled-${connection.id}`}
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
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

export function DeleteGitConnectionButton({
  connectionId,
  name,
}: {
  connectionId: number
  name: string
}) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)

  async function remove() {
    if (!confirm(`确定删除 Git 连接「${name}」？`)) return
    setLoading(true)
    try {
      const res = await fetch(`/api/git-connections/${connectionId}`, { method: "DELETE" })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        toast.success("Git 连接已删除")
        router.refresh()
      } else {
        // 409：连接仍被 active 项目引用，列出项目名让用户知道先处理哪些
        const names = Array.isArray(data.projects) ? data.projects.join("、") : ""
        toast.error(data.error ?? "删除失败", {
          description: names ? `引用它的项目：${names}` : undefined,
        })
      }
    } catch {
      toast.error("删除失败，请稍后重试")
    } finally {
      setLoading(false)
    }
  }

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={remove}
      disabled={loading}
      className="text-destructive focus:bg-destructive/10 focus:text-destructive"
    >
      删除
    </Button>
  )
}

export function ToggleGitConnectionButton({
  connectionId,
  enabled,
}: {
  connectionId: number
  enabled: boolean
}) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)

  async function toggle(next: boolean) {
    setLoading(true)
    try {
      const res = await fetch(`/api/git-connections/${connectionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      })
      const data = await res.json()
      if (res.ok) {
        toast.success(next ? "已启用" : "已停用")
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
      aria-label="启用状态"
    />
  )
}
