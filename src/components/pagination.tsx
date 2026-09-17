import Link from "next/link"
import { PAGE_SIZE_OPTIONS } from "@/lib/paging"
import { cn } from "@/lib/utils"

export type PagingSearchParams = Record<string, string | undefined>

function buildHref(
  basePath: string,
  params: PagingSearchParams,
  overrides: PagingSearchParams,
): string {
  const merged = { ...params, ...overrides }
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(merged)) {
    if (v) sp.set(k, v)
  }
  const qs = sp.toString()
  return qs ? `${basePath}?${qs}` : basePath
}

function pageWindow(current: number, totalPages: number): (number | "…")[] {
  if (totalPages <= 9) {
    return Array.from({ length: totalPages }, (_, i) => i + 1)
  }
  const out: (number | "…")[] = [1]
  const lo = Math.max(2, current - 1)
  const hi = Math.min(totalPages - 1, current + 1)
  if (lo > 2) out.push("…")
  for (let i = lo; i <= hi; i++) out.push(i)
  if (hi < totalPages - 1) out.push("…")
  out.push(totalPages)
  return out
}

/** 服务端渲染分页链接：上一页/下一页 + 页码 + 每页条数（保留既有筛选参数） */
export function Pagination({
  basePath,
  page,
  pageSize,
  total,
  params,
}: {
  basePath: string
  page: number
  pageSize: number
  total: number
  params: PagingSearchParams
}) {
  if (total <= 0) return null
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const current = Math.min(Math.max(1, page), totalPages)

  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="text-xs text-muted-foreground">
        共 {total} 条 · 第 {current}/{totalPages} 页 · 每页
        {PAGE_SIZE_OPTIONS.map((s) => (
          <Link
            key={s}
            href={buildHref(basePath, params, { pageSize: String(s), page: "1" })}
            className={cn(
              "ml-1",
              s === pageSize ? "font-semibold text-foreground" : "underline hover:text-foreground",
            )}
          >
            {s}
          </Link>
        ))}
      </div>
      <div className="flex items-center gap-1">
        {current > 1 && (
          <Link
            href={buildHref(basePath, params, { page: String(current - 1) })}
            className="rounded-md border px-2 py-1 text-xs hover:bg-accent"
          >
            上一页
          </Link>
        )}
        {pageWindow(current, totalPages).map((p, i) =>
          p === "…" ? (
            <span key={`ellipsis-${i}`} className="px-1 text-xs text-muted-foreground">
              …
            </span>
          ) : p === current ? (
            <span
              key={p}
              className="rounded-md border border-primary bg-primary px-2 py-1 text-xs text-primary-foreground"
            >
              {p}
            </span>
          ) : (
            <Link
              key={p}
              href={buildHref(basePath, params, { page: String(p) })}
              className="rounded-md border px-2 py-1 text-xs hover:bg-accent"
            >
              {p}
            </Link>
          ),
        )}
        {current < totalPages && (
          <Link
            href={buildHref(basePath, params, { page: String(current + 1) })}
            className="rounded-md border px-2 py-1 text-xs hover:bg-accent"
          >
            下一页
          </Link>
        )}
      </div>
    </div>
  )
}
