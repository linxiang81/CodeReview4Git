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
import { cn } from "@/lib/utils"

const PLATFORMS = [
  { value: "dingtalk", label: "钉钉" },
  { value: "feishu", label: "飞书" },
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
    <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="通知平台">
      {PLATFORMS.map((p) => (
        <button
          key={p.value}
          type="button"
          id={`${idPrefix}-${p.value}`}
          disabled={disabled}
          onClick={() => onChange(p.value)}
          className={cn(
            "rounded px-3 py-1 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50",
            value === p.value
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {p.label}
        </button>
      ))}
    </div>
  )
}

export function CreateNotifyConfigButton() {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState("")
  const [platform, setPlatform] = useState<Platform>("dingtalk")
  const [webhookUrl, setWebhookUrl] = useState("")
  const [secret, setSecret] = useState("")
  const [enabled, setEnabled] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  function handleOpenChange(next: boolean) {
    if (next) {
      setName("")
      setPlatform("dingtalk")
      setWebhookUrl("")
      setSecret("")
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
      const res = await fetch("/api/notification-configs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          platform,
          webhookUrl,
          ...(secret ? { secret } : {}),
          enabled,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "创建失败")
        return
      }
      setOpen(false)
      toast.success("通知配置已创建")
      router.refresh()
    } catch (err) {
      console.error("[notify-config] 创建失败", err)
      setError("网络错误，请稍后重试")
    } finally {
      setLoading(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button>新建通知配置</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>新建通知配置</DialogTitle>
          <DialogDescription>
            一条通知配置对应一个机器人。Webhook 地址与加签密钥都加密存储，不会回显。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="nc-name">名称</Label>
            <Input
              id="nc-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：研发群-钉钉"
              required
            />
          </div>
          <div className="space-y-2">
            <Label>平台</Label>
            <PlatformPicker value={platform} onChange={setPlatform} idPrefix="nc-create-platform" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="nc-url">Webhook 地址</Label>
            <Input
              id="nc-url"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="https://oapi.dingtalk.com/robot/send?access_token=..."
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="nc-secret">加签密钥（可选）</Label>
            <Input
              id="nc-secret"
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              autoComplete="new-password"
            />
          </div>
          <div className="flex h-9 items-center justify-between">
            <Label htmlFor="nc-enabled">启用</Label>
            <Switch id="nc-enabled" checked={enabled} onCheckedChange={setEnabled} />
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

export type EditableNotifyConfig = {
  id: number
  name: string
  platform: Platform
  enabled: boolean
  hasSecret: boolean
  webhookPreview: string
}

export function EditNotifyConfigButton({ config }: { config: EditableNotifyConfig }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(config.name)
  const [platform, setPlatform] = useState<Platform>(config.platform)
  const [webhookUrl, setWebhookUrl] = useState("")
  const [secret, setSecret] = useState("")
  const [enabled, setEnabled] = useState(config.enabled)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  function handleOpenChange(next: boolean) {
    if (next) {
      setName(config.name)
      setPlatform(config.platform)
      setWebhookUrl("")
      setSecret("")
      setEnabled(config.enabled)
      setError(null)
    }
    setOpen(next)
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/notification-configs/${config.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          platform,
          ...(webhookUrl ? { webhookUrl } : {}),
          ...(secret ? { secret } : {}),
          enabled,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "保存失败")
        return
      }
      setOpen(false)
      toast.success("通知配置已保存")
      router.refresh()
    } catch (err) {
      console.error("[notify-config] 保存失败", err)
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
          <DialogTitle>编辑通知配置 - {config.name}</DialogTitle>
          <DialogDescription>
            Webhook 地址与加签密钥加密存储，不回显；留空表示保持不变。当前地址：{config.webhookPreview}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor={`nc-edit-name-${config.id}`}>名称</Label>
            <Input
              id={`nc-edit-name-${config.id}`}
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div className="space-y-2">
            <Label>平台</Label>
            <PlatformPicker
              value={platform}
              onChange={setPlatform}
              idPrefix={`nc-edit-platform-${config.id}`}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`nc-edit-url-${config.id}`}>Webhook 地址（留空保持不变）</Label>
            <Input
              id={`nc-edit-url-${config.id}`}
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder={config.webhookPreview}
              required={false}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={`nc-edit-secret-${config.id}`}>
              加签密钥{config.hasSecret ? "（已配置，留空保持不变）" : "（可选）"}
            </Label>
            <Input
              id={`nc-edit-secret-${config.id}`}
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              placeholder={config.hasSecret ? "留空保持不变" : "可选"}
              autoComplete="new-password"
            />
          </div>
          <div className="flex h-9 items-center justify-between">
            <Label htmlFor={`nc-edit-enabled-${config.id}`}>启用（停用后不推送，绑定保留）</Label>
            <Switch
              id={`nc-edit-enabled-${config.id}`}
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

export function TestNotifyConfigButton({ configId }: { configId: number }) {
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
            const res = await fetch(`/api/notification-configs/${configId}`, { method: "POST" })
            const data = await res.json()
            setResult(`${data.ok ? "✓" : "✗"} ${data.message ?? ""}`)
          } catch (err) {
            console.error("[notify-config] 测试推送失败", err)
            setResult("✗ 网络错误，请稍后重试")
          } finally {
            setLoading(false)
          }
        }}
      >
        {loading ? "推送中…" : "测试推送"}
      </Button>
      {result && <span className="text-xs text-muted-foreground">{result}</span>}
    </span>
  )
}

export function DeleteNotifyConfigButton({ configId, inUse }: { configId: number; inUse: boolean }) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  return (
    <Button
      variant="destructive"
      size="sm"
      disabled={loading || inUse}
      title={inUse ? "正被项目或系统设置引用" : undefined}
      onClick={async () => {
        if (!confirm("确定删除该通知配置？")) return
        setLoading(true)
        try {
          const res = await fetch(`/api/notification-configs/${configId}`, { method: "DELETE" })
          if (res.ok) {
            toast.success("通知配置已删除")
            router.refresh()
          } else {
            const data = await res.json()
            toast.error(data.error ?? "删除失败")
          }
        } catch (err) {
          console.error("[notify-config] 删除失败", err)
          toast.error("网络错误，请稍后重试")
        } finally {
          setLoading(false)
        }
      }}
    >
      删除
    </Button>
  )
}
