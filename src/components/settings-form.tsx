"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

type Settings = {
  baseUrl: string
  reviewTimeoutMinutes: string
  weeklyCron: string
  weeklyReportPeriod: "current" | "previous"
  systemDingtalkUrl: string
  systemDingtalkSecret: string
  systemFeishuUrl: string
  systemFeishuSecret: string
  ocrViewerPort: string
}

export function SettingsForm({ initial }: { initial: Settings }) {
  const router = useRouter()
  const [s, setS] = useState<Settings>(initial)
  const [msg, setMsg] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  function set<K extends keyof Settings>(key: K, value: Settings[K]) {
    setS((prev) => ({ ...prev, [key]: value }))
  }

  async function save(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setMsg(null)
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseUrl: s.baseUrl,
          reviewTimeoutMinutes: Number(s.reviewTimeoutMinutes),
          weeklyCron: s.weeklyCron,
          weeklyReportPeriod: s.weeklyReportPeriod,
          systemDingtalkUrl: s.systemDingtalkUrl,
          systemDingtalkSecret: s.systemDingtalkSecret,
          systemFeishuUrl: s.systemFeishuUrl,
          systemFeishuSecret: s.systemFeishuSecret,
          ocrViewerPort: s.ocrViewerPort,
        }),
      })
      const data = await res.json()
      setMsg(res.ok ? "已保存" : (data.error ?? "保存失败"))
      if (res.ok) router.refresh()
    } finally {
      setLoading(false)
    }
  }

  async function probeViewer() {
    setMsg("正在探测 OCR viewer…")
    const res = await fetch("/api/settings", { method: "POST" })
    const data = await res.json()
    setMsg(data.message)
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">站点</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="s-base">对外地址 BASE_URL（消息链接与 webhook 回调）</Label>
            <Input id="s-base" value={s.baseUrl} onChange={(e) => set("baseUrl", e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="s-timeout">单次审核超时（分钟）</Label>
            <Input
              id="s-timeout"
              type="number"
              min={1}
              value={s.reviewTimeoutMinutes}
              onChange={(e) => set("reviewTimeoutMinutes", e.target.value)}
            />
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">OCR Viewer</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="s-port">Viewer 端口</Label>
            <Input id="s-port" value={s.ocrViewerPort} onChange={(e) => set("ocrViewerPort", e.target.value)} />
          </div>
          <div className="flex items-end">
            <Button type="button" variant="outline" onClick={probeViewer}>
              探测并启动 Viewer
            </Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">代码提交（周）</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="s-cron">Cron 表达式（默认每周日 23:00）</Label>
            <Input id="s-cron" value={s.weeklyCron} onChange={(e) => set("weeklyCron", e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="s-period">推送内容周期（仅定时推送）</Label>
            <Select
              value={s.weeklyReportPeriod}
              onValueChange={(v) => set("weeklyReportPeriod", v as "current" | "previous")}
            >
              <SelectTrigger id="s-period">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="current">本周（current）</SelectItem>
                <SelectItem value="previous">上一周（previous）</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              周一早上触发建议选「上一周」；周日晚触发建议选「本周」；仅影响定时推送，页面手动推送按当前查看周期。
            </p>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">系统级通知渠道（周报与告警）</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="s-ding">钉钉机器人 Webhook</Label>
            <Input id="s-ding" value={s.systemDingtalkUrl} onChange={(e) => set("systemDingtalkUrl", e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="s-ding-sec">钉钉加签密钥</Label>
            <Input
              id="s-ding-sec"
              type="password"
              value={s.systemDingtalkSecret}
              onChange={(e) => set("systemDingtalkSecret", e.target.value)}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="s-feishu">飞书机器人 Webhook</Label>
            <Input id="s-feishu" value={s.systemFeishuUrl} onChange={(e) => set("systemFeishuUrl", e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="s-feishu-sec">飞书加签密钥</Label>
            <Input
              id="s-feishu-sec"
              type="password"
              value={s.systemFeishuSecret}
              onChange={(e) => set("systemFeishuSecret", e.target.value)}
            />
          </div>
        </CardContent>
      </Card>
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={loading}>
          {loading ? "保存中…" : "保存设置"}
        </Button>
        {msg && <span className="text-sm text-muted-foreground">{msg}</span>}
      </div>
    </form>
  )
}
