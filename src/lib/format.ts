import { isZeroSha } from "@/lib/webhook-adapters"

/** 毫秒时长 → 紧凑文案：45s / 3m25s / 1h2m3s（负数按 0 处理） */
export function formatDurationMs(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return `${h}h${m}m${s}s`
  if (m > 0) return `${m}m${s}s`
  return `${s}s`
}

export function formatReviewBase(ref: string | null, short = false): string {
  if (!ref) return "-"
  if (isZeroSha(ref)) return "新分支首推"
  return short ? ref.slice(0, 7) : ref
}
