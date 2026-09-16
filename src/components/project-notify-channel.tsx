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

export function NotifyChannelButton({
  projectId,
  initial,
}: {
  projectId: number
  initial: { dingtalkUrl: string; feishuUrl: string; hasDingtalkSecret: boolean; hasFeishuSecret: boolean } | null
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [dingtalkUrl, setDingtalkUrl] = useState(initial?.dingtalkUrl ?? "")
  const [dingtalkSecret, setDingtalkSecret] = useState("")
  const [feishuUrl, setFeishuUrl] = useState(initial?.feishuUrl ?? "")
  const [feishuSecret, setFeishuSecret] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/projects/${projectId}/notify-channel`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          dingtalkWebhookUrl: dingtalkUrl || null,
          dingtalkSecret: dingtalkSecret || undefined,
          feishuWebhookUrl: feishuUrl || null,
          feishuSecret: feishuSecret || undefined,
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
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          通知渠道
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>项目通知渠道</DialogTitle>
          <DialogDescription>审核结果将推送到项目配置的钉钉/飞书群机器人</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="ding-url">钉钉机器人 Webhook</Label>
            <Input
              id="ding-url"
              placeholder="https://oapi.dingtalk.com/robot/send?access_token=..."
              value={dingtalkUrl}
              onChange={(e) => setDingtalkUrl(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="ding-secret">
              钉钉加签密钥{initial?.hasDingtalkSecret ? "（已配置，留空保持不变）" : "（可选）"}
            </Label>
            <Input
              id="ding-secret"
              type="password"
              value={dingtalkSecret}
              onChange={(e) => setDingtalkSecret(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="feishu-url">飞书机器人 Webhook</Label>
            <Input
              id="feishu-url"
              placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
              value={feishuUrl}
              onChange={(e) => setFeishuUrl(e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="feishu-secret">
              飞书加签密钥{initial?.hasFeishuSecret ? "（已配置，留空保持不变）" : "（可选）"}
            </Label>
            <Input
              id="feishu-secret"
              type="password"
              value={feishuSecret}
              onChange={(e) => setFeishuSecret(e.target.value)}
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

export function WebhookRegisterButton({ projectId }: { projectId: number }) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={loading}
      onClick={async () => {
        setLoading(true)
        try {
          const res = await fetch(`/api/projects/${projectId}/webhook`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "register" }),
          })
          const data = await res.json()
          if (data.ok) router.refresh()
          else alert(data.message ?? "注册失败")
        } finally {
          setLoading(false)
        }
      }}
    >
      重注册 webhook
    </Button>
  )
}
