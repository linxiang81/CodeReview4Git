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

export function CreateLlmButton() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [baseUrl, setBaseUrl] = useState("")
  const [apiKey, setApiKey] = useState("")
  const [modelName, setModelName] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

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
      setName("")
      setBaseUrl("")
      setApiKey("")
      setModelName("")
      router.refresh()
    } finally {
      setLoading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>新建 LLM 配置</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>新建 LLM 配置</DialogTitle>
          <DialogDescription>OpenAI 兼容接口；密钥将加密存储</DialogDescription>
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
              {loading ? "创建中…" : "创建"}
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
