"use client"

import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"

export type NotifyConfigOption = {
  id: number
  name: string
  platform: "dingtalk" | "feishu"
  enabled: boolean
}

const PLATFORM_LABEL: Record<NotifyConfigOption["platform"], string> = {
  dingtalk: "钉钉",
  feishu: "飞书",
}

/**
 * 通知配置多选。
 * - 全不选 = 不通知
 * - 已停用的配置不再作为新选项列出，但已选中的仍显示并标注「已停用」（不静默清空绑定）
 */
export function NotifyConfigMultiSelect({
  options,
  value,
  onChange,
  emptyHint = "暂无通知配置，请先到「通知配置」页面创建",
  idPrefix,
}: {
  options: NotifyConfigOption[]
  value: number[]
  onChange: (next: number[]) => void
  emptyHint?: string
  idPrefix: string
}) {
  const selected = new Set(value)
  // 已选中的即使停用也要列出
  const visible = options.filter((o) => o.enabled || selected.has(o.id))

  function toggle(id: number, checked: boolean) {
    const next = checked
      ? [...value.filter((v) => v !== id), id]
      : value.filter((v) => v !== id)
    onChange([...next].sort((a, b) => a - b))
  }

  if (visible.length === 0) {
    return <p className="text-xs text-muted-foreground">{emptyHint}</p>
  }

  return (
    <div className="space-y-1.5">
      {visible.map((o) => {
        const id = `${idPrefix}-${o.id}`
        return (
          <label
            key={o.id}
            htmlFor={id}
            className={cn(
              "flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-2 text-sm transition-colors",
              selected.has(o.id) ? "border-primary bg-primary/5" : "hover:bg-muted",
              !o.enabled && "opacity-70",
            )}
          >
            <Checkbox
              id={id}
              checked={selected.has(o.id)}
              onCheckedChange={(v) => toggle(o.id, v === true)}
            />
            <span className="font-medium">{o.name}</span>
            <Badge variant="outline">{PLATFORM_LABEL[o.platform]}</Badge>
            {!o.enabled && <Badge variant="secondary">已停用</Badge>}
          </label>
        )
      })}
    </div>
  )
}
