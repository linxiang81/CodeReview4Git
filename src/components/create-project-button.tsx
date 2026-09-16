"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

type LlmOption = { id: number; name: string; modelName: string }

export function CreateProjectButton({ llmOptions }: { llmOptions: LlmOption[] }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [gitUrl, setGitUrl] = useState("")
  const [authType, setAuthType] = useState("https")
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [sshKey, setSshKey] = useState("")
  const [platform, setPlatform] = useState("gitea")
  const [apiBaseUrl, setApiBaseUrl] = useState("")
  const [defaultBranch, setDefaultBranch] = useState("")
  const [llmConfigId, setLlmConfigId] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    try {
      const payload: Record<string, unknown> = {
        name,
        gitUrl,
        authType,
        platform,
        apiBaseUrl: apiBaseUrl || null,
        defaultBranch: defaultBranch || null,
        llmConfigId: llmConfigId ? Number(llmConfigId) : null,
      }
      if (authType === "https") {
        payload.username = username || null
        payload.password = password
      } else {
        payload.sshKey = sshKey
      }
      const res = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "创建失败")
        return
      }
      setOpen(false)
      setName("")
      setGitUrl("")
      setUsername("")
      setPassword("")
      setSshKey("")
      setDefaultBranch("")
      setLlmConfigId("")
      router.refresh()
    } finally {
      setLoading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>添加项目</Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>添加项目</DialogTitle>
          <DialogDescription>保存后将自动克隆仓库并注册 webhook</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="p-name">项目名称</Label>
            <Input id="p-name" value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="p-url">Git 仓库地址</Label>
            <Input
              id="p-url"
              placeholder="https://host/owner/repo.git"
              value={gitUrl}
              onChange={(e) => setGitUrl(e.target.value)}
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label>认证方式</Label>
              <Select value={authType} onValueChange={setAuthType}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="https">HTTPS</SelectItem>
                  <SelectItem value="ssh">SSH 私钥</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>平台</Label>
              <Select value={platform} onValueChange={setPlatform}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="gitea">Gitea</SelectItem>
                  <SelectItem value="gitlab">GitLab</SelectItem>
                  <SelectItem value="github">GitHub</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {authType === "https" ? (
            <>
              <div className="space-y-2">
                <Label htmlFor="p-user">用户名（可选）</Label>
                <Input id="p-user" value={username} onChange={(e) => setUsername(e.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="p-pass">密码 / Access Token</Label>
                <Input
                  id="p-pass"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
            </>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="p-key">SSH 私钥</Label>
              <Textarea
                id="p-key"
                rows={5}
                placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                value={sshKey}
                onChange={(e) => setSshKey(e.target.value)}
                className="font-mono text-xs"
                required
              />
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor="p-api">平台 API 地址（用于自动注册 webhook）</Label>
            <Input
              id="p-api"
              placeholder="例如 http://localhost:3033"
              value={apiBaseUrl}
              onChange={(e) => setApiBaseUrl(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="p-branch">默认分支（可选，默认为仓库克隆后 HEAD）</Label>
            <Input
              id="p-branch"
              placeholder="main"
              value={defaultBranch}
              onChange={(e) => setDefaultBranch(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label>审核用 LLM</Label>
            <Select value={llmConfigId || undefined} onValueChange={setLlmConfigId}>
              <SelectTrigger>
                <SelectValue placeholder="选择 LLM 配置" />
              </SelectTrigger>
              <SelectContent>
                {llmOptions.map((l) => (
                  <SelectItem key={l.id} value={String(l.id)}>
                    {l.name}（{l.modelName}）
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="submit" disabled={loading}>
              {loading ? "创建并克隆中…" : "创建"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
