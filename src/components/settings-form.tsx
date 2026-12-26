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
import { Switch } from "@/components/ui/switch"
import { ANONYMOUS_REVIEW_WINDOW_DAYS } from "@/lib/anonymous-view"
import { DEFAULT_SITE_TITLE } from "@/lib/site-title"
import {
  NotifyConfigMultiSelect,
  type NotifyConfigOption,
} from "@/components/notify-config-multi-select"

type Settings = {
  baseUrl: string
  siteTitle: string
  reviewTimeoutMinutes: string
  reviewConcurrency: string
  reviewMaxParallel: string
  reviewLanguage: string | null
  weeklyCron: string
  weeklyReportPeriod: "current" | "previous"
  systemReportNotifyConfigIds: number[]
  systemAlertNotifyConfigIds: number[]
  allowAnonymousView: boolean
}

export function SettingsForm({
  initial,
  notifyOptions,
}: {
  initial: Settings
  notifyOptions: NotifyConfigOption[]
}) {
  const router = useRouter()
  const [s, setS] = useState<Settings>(initial)
  const [languageEdited, setLanguageEdited] = useState(false)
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
          siteTitle: s.siteTitle,
          reviewTimeoutMinutes: Number(s.reviewTimeoutMinutes),
          reviewConcurrency: Number(s.reviewConcurrency),
          reviewMaxParallel: Number(s.reviewMaxParallel),
          reviewLanguage: languageEdited ? s.reviewLanguage : undefined,
          weeklyCron: s.weeklyCron,
          weeklyReportPeriod: s.weeklyReportPeriod,
          systemReportNotifyConfigIds: s.systemReportNotifyConfigIds,
          systemAlertNotifyConfigIds: s.systemAlertNotifyConfigIds,
          allowAnonymousView: s.allowAnonymousView,
        }),
      })
      const data = await res.json()
      setMsg(res.ok ? "已保存" : (data.error ?? "保存失败"))
      if (res.ok) {
        set("siteTitle", s.siteTitle.trim() || DEFAULT_SITE_TITLE)
        setLanguageEdited(false)
        router.refresh()
      }
    } catch (err) {
      console.error("[settings] 保存失败", err)
      setMsg("网络错误，请检查网络后重试")
    } finally {
      setLoading(false)
    }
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
            <Label htmlFor="s-site-title">站点标题名称</Label>
            <Input
              id="s-site-title"
              value={s.siteTitle}
              onChange={(e) => set("siteTitle", e.target.value)}
              placeholder={DEFAULT_SITE_TITLE}
              maxLength={64}
              disabled={loading}
              aria-describedby="s-site-title-help"
            />
            <p id="s-site-title-help" className="text-xs text-muted-foreground">
              浏览器标签页标题中显示的站点名称，留空恢复默认值 {DEFAULT_SITE_TITLE}。
              审核详情页显示为「#编号·站点名称」。
            </p>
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
          <div className="space-y-2">
            <Label htmlFor="s-concurrency">单次审核并行数量（默认 4，范围 1–16）</Label>
            <Input
              id="s-concurrency"
              type="number"
              min={1}
              max={16}
              value={s.reviewConcurrency}
              onChange={(e) => set("reviewConcurrency", e.target.value)}
              disabled={loading}
            />
            <p className="text-xs text-muted-foreground">
              同一次审核中并行处理的文件数（OCR --concurrency）。数值越大会更快，但更消耗 LLM 并发与配额。
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="s-max-parallel">最大并行审核数（默认 2，范围 1–16）</Label>
            <Input
              id="s-max-parallel"
              type="number"
              min={1}
              max={16}
              value={s.reviewMaxParallel}
              onChange={(e) => set("reviewMaxParallel", e.target.value)}
              disabled={loading}
              aria-describedby="s-max-parallel-help"
            />
            <p id="s-max-parallel-help" className="text-xs text-muted-foreground">
              不同项目的审核可以同时进行；同一项目的审核始终按排队顺序逐条串行执行。默认值为 2。
              总并发约为「最大并行审核数 × 单次审核并行数量」，两者都在本页配置，请结合 LLM 配额调整。
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="s-review-language">Open Code Review 输出语言</Label>
            <Input
              id="s-review-language"
              value={s.reviewLanguage ?? ""}
              onChange={(e) => {
                set("reviewLanguage", e.target.value)
                setLanguageEdited(true)
              }}
              placeholder="例如：简体中文、English、日本語"
              maxLength={64}
              disabled={loading}
              aria-describedby="s-review-language-help"
            />
            <p id="s-review-language-help" className="text-xs text-muted-foreground">
              后续审核使用此语言。清空后恢复 OCR 自身的语言设置。
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="s-anon">允许匿名查看审核信息</Label>
            <div className="flex h-9 items-center">
              <Switch
                id="s-anon"
                checked={s.allowAnonymousView}
                onCheckedChange={(v) => set("allowAnonymousView", v)}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              开启后，未登录用户仅允许查阅最近{ANONYMOUS_REVIEW_WINDOW_DAYS}天内的审核记录
            </p>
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
          <CardTitle className="text-base">系统通知配置</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label>代码提交统计推送</Label>
            <NotifyConfigMultiSelect
              idPrefix="s-report-notify"
              options={notifyOptions}
              value={s.systemReportNotifyConfigIds}
              onChange={(v) => set("systemReportNotifyConfigIds", v)}
              emptyHint="暂无通知配置，请先到「通知配置」页面创建"
            />
            <p className="text-xs text-muted-foreground">
              定时周报与页面手动推送共用这一组；不勾选任何配置表示不推送。
            </p>
          </div>
          <div className="space-y-1.5">
            <Label>LLM 失效告警</Label>
            <NotifyConfigMultiSelect
              idPrefix="s-alert-notify"
              options={notifyOptions}
              value={s.systemAlertNotifyConfigIds}
              onChange={(v) => set("systemAlertNotifyConfigIds", v)}
              emptyHint="暂无通知配置，请先到「通知配置」页面创建"
            />
            <p className="text-xs text-muted-foreground">
              审核因 LLM 失效而失败时推送到这一组；不勾选任何配置表示不推送。
            </p>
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
