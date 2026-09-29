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
import { Switch } from "@/components/ui/switch"

export function CreateLlmButton() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [baseUrl, setBaseUrl] = useState("")
  const [apiKey, setApiKey] = useState("")
  const [modelName, setModelName] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  function handleOpenChange(next: boolean) {
    if (next) {
      setName("")
      setBaseUrl("")
      setApiKey("")
      setModelName("")
      setError(null)
    }
    setOpen(next)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    try {
      const res = await fetch("/api/llm-configs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, baseUrl, apiKey, modelName, enabled: true }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "创建失败")
        return
      }
      setOpen(false)
      router.refresh()
    } finally {
      setLoading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button>新建 LLM 配置</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>新建 LLM 配置</DialogTitle>
          <DialogDescription>
            OpenAI 兼容接口；密钥将加密存储。保存前会自动进行连接测试，测试通过才算创建成功。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="llm-name">名称</Label>
            <Input id="llm-name" value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="llm-url">Base URL</Label>
            <Input
              id="llm-url"
              placeholder="https://example.com/v1"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="llm-key">API Key</Label>
            <Input id="llm-key" type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="llm-model">模型名</Label>
            <Input
              id="llm-model"
              placeholder="例如 openai/gpt-4o"
              value={modelName}
              onChange={(e) => setModelName(e.target.value)}
              required
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="submit" disabled={loading}>
              {loading ? "连接测试并创建中…" : "连接测试并创建"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export type EditableLlmConfig = {
  id: number
  name: string
  baseUrl: string
  modelName: string
  enabled: boolean
}

export function EditLlmButton({ config }: { config: EditableLlmConfig }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(config.name)
  const [baseUrl, setBaseUrl] = useState(config.baseUrl)
  const [apiKey, setApiKey] = useState("")
  const [modelName, setModelName] = useState(config.modelName)
  const [enabled, setEnabled] = useState(config.enabled)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  function handleOpenChange(next: boolean) {
    if (next) {
      setName(config.name)
      setBaseUrl(config.baseUrl)
      setApiKey("")
      setModelName(config.modelName)
      setEnabled(config.enabled)
      setError(null)
    }
    setOpen(next)
  }

  const connChanged =
    apiKey !== "" || baseUrl !== config.baseUrl || modelName !== config.modelName

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/llm-configs/${config.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          baseUrl,
          ...(apiKey ? { apiKey } : {}),
          modelName,
          enabled,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "保存失败")
        return
      }
      setOpen(false)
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
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>编辑 LLM 配置 - {config.name}</DialogTitle>
          <DialogDescription>
            密钥加密存储，已保存的 API Key 不会回显，留空表示保持不变。连接信息有变更时，保存前会自动进行连接测试，测试通过才算保存成功。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor={`llm-edit-name-${config.id}`}>名称</Label>
            <Input
              id={`llm-edit-name-${config.id}`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`llm-edit-url-${config.id}`}>Base URL</Label>
            <Input
              id={`llm-edit-url-${config.id}`}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`llm-edit-key-${config.id}`}>API Key（留空保持不变）</Label>
            <Input
              id={`llm-edit-key-${config.id}`}
              type="password"
              placeholder="留空保持不变"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              autoComplete="new-password"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`llm-edit-model-${config.id}`}>模型名</Label>
            <Input
              id={`llm-edit-model-${config.id}`}
              value={modelName}
              onChange={(e) => setModelName(e.target.value)}
              required
            />
          </div>
          <div className="flex h-9 items-center justify-between">
            <Label htmlFor={`llm-edit-enabled-${config.id}`}>启用（停用后项目不可选择该配置）</Label>
            <Switch
              id={`llm-edit-enabled-${config.id}`}
              checked={enabled}
              onCheckedChange={setEnabled}
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="submit" disabled={loading}>
              {loading
                ? connChanged
                  ? "连接测试并保存中…"
                  : "保存中…"
                : connChanged
                  ? "连接测试并保存"
                  : "保存"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function TestLlmButton({ configId }: { configId: number }) {
  const [result, setResult] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  return (
    <span className="inline-flex items-center gap-2">
      <Button
        variant="outline"
        size="sm"
        disabled={loading}
        onClick={async () => {
          setLoading(true)
          setResult(null)
          try {
            const res = await fetch(`/api/llm-configs/${configId}`, { method: "POST" })
            const data = await res.json()
            setResult(`${data.ok ? "✓" : "✗"} ${data.message ?? ""}`)
          } finally {
            setLoading(false)
          }
        }}
      >
        {loading ? "测试中…" : "测试连接"}
      </Button>
      {result && <span className="text-xs text-muted-foreground">{result}</span>}
    </span>
  )
}

export function DeleteLlmButton({ configId, inUse }: { configId: number; inUse: boolean }) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  return (
    <Button
      variant="destructive"
      size="sm"
      disabled={loading || inUse}
      title={inUse ? "正被项目引用" : undefined}
      onClick={async () => {
        if (!confirm("确定删除该 LLM 配置？")) return
        setLoading(true)
        try {
          const res = await fetch(`/api/llm-configs/${configId}`, { method: "DELETE" })
          if (res.ok) router.refresh()
          else {
            const data = await res.json()
            alert(data.error ?? "删除失败")
          }
        } finally {
          setLoading(false)
        }
      }}
    >
      删除
    </Button>
  )
}
