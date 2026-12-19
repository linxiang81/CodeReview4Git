"use client"

import { ChevronDown } from "lucide-react"
import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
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
 * 通知配置多选下拉。
 * - 全不选 = 不通知
 * - 已停用的配置仍作为选项列出并标注「已停用」（保留已选绑定，可取消勾选）
 * - 下拉内用复选框，点击后保持展开以便连续多选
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
  const visible = options.filter((o) => o.enabled || selected.has(o.id))
  const selectedOptions = options.filter((o) => selected.has(o.id))

  function toggle(id: number, checked: boolean) {
    const next = checked
      ? [...value.filter((v) => v !== id), id]
      : value.filter((v) => v !== id)
    onChange([...next].sort((a, b) => a - b))
  }

  if (visible.length === 0) {
    return <p className="text-xs text-muted-foreground">{emptyHint}</p>
  }

  const summary =
    selectedOptions.length === 0
      ? "未选择（不通知）"
      : selectedOptions.map((o) => o.name).join("、")

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          id={`${idPrefix}-trigger`}
          aria-label="选择通知配置"
          className={cn(
            "flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 py-2 text-left text-sm shadow-sm ring-offset-background transition-colors focus:outline-none focus:ring-1 focus:ring-ring data-[state=open]:ring-1 data-[state=open]:ring-ring",
          )}
        >
          <span
            className={cn(
              "line-clamp-1",
              selectedOptions.length === 0 && "text-muted-foreground",
            )}
          >
            {summary}
          </span>
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
            {selectedOptions.length > 0 && <span>已选 {selectedOptions.length}</span>}
            <ChevronDown className="h-4 w-4 opacity-50" />
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="max-h-72 w-[var(--radix-dropdown-menu-trigger-width)] min-w-[220px] overflow-y-auto"
      >
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          可多选，全部不选表示不通知
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {visible.map((o) => {
          const id = `${idPrefix}-${o.id}`
          return (
            <DropdownMenuItem
              key={o.id}
              id={id}
              role="menuitemcheckbox"
              aria-checked={selected.has(o.id)}
              onSelect={(e) => {
                e.preventDefault()
                toggle(o.id, !selected.has(o.id))
              }}
              className={cn(
                "gap-2 py-2",
                !o.enabled && "opacity-70",
              )}
            >
              <Checkbox
                checked={selected.has(o.id)}
                tabIndex={-1}
                aria-hidden="true"
                className="pointer-events-none"
              />
              <span className="truncate font-medium">{o.name}</span>
              <Badge variant="outline" className="shrink-0">
                {PLATFORM_LABEL[o.platform]}
              </Badge>
              {!o.enabled && (
                <Badge variant="secondary" className="shrink-0">
                  已停用
                </Badge>
              )}
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
