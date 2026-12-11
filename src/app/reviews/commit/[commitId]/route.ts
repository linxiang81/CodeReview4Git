import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { projects } from "@/db/schema"
import {
  findLatestReviewByCommit,
  isFullCommitSha,
  requireReviewViewAccess,
} from "@/lib/review-detail-access"
import { readReportOutput } from "@/lib/report-output"

/**
 * 按完整提交 SHA 查询审核记录，返回 JSON（不再渲染页面）。
 *
 * 为什么是 Route Handler 而不是 Page：Next 不允许同一路由段同时存在
 * page.tsx 与 route.ts（node_modules/next/dist/docs/01-app/01-getting-started/
 * 15-route-handlers.md），而本地址要「彻底不渲染、只出 JSON」，
 * 故删掉 page.tsx、改由 route.ts 承接，URL 不变。
 *
 * 鉴权沿用 requireReviewViewAccess()：未登录且未开匿名查看时 redirect("/login")，
 * 在 Route Handler 里被 Next 转成 307 + Location（next/dist/server/route-modules/
 * app-route/module.js 的 handleHandlerError）；强制改密时同理跳 /change-password。
 */

/** 轮询提示：未完成（排队中/审核中）或查不到时，告知客户端多久后再查同一地址。 */
const RETRY_AFTER = "120"

/**
 * 禁止缓存。
 *
 * Route Handler 默认不带 Cache-Control，而旧的 SSR 页面带的是
 * `private, no-cache, no-store, max-age=0, must-revalidate`。不补上的话，
 * 中间的反代 / 浏览器可能把「未登记」的 404 缓存下来——而 README 文档化的
 * 轮询语义恰恰依赖同一地址从 404 变成 200。状态每次都要重新查库，故一律 no-store。
 */
const NO_CACHE = "private, no-cache, no-store, max-age=0, must-revalidate"

/**
 * 不外泄的字段：服务器本地绝对路径、内部 LLM 配置 id，以及作者姓名/邮箱类字段。
 *
 * 作者类字段含 mainAuthorName / mainAuthorEmail / authorsJson（各作者姓名与邮箱的 JSON）
 * 与 latestCommitterName；本地址可匿名查看，故一律剔除。字段名实际为 authorsJson
 * （复数），同时删 authorJson 以防命名漂移时漏出。
 *
 * provider 名掩码：报告 JSON 里的 llm.provider / manifest.execution.provider 等
 * 记录的是 site-llm-<llmConfigId>（worker 以 --provider 传入），只删 llmConfigId
 * 而原样返回 output 等于把刚删掉的内部 id 后缀重新泄给调用方，故对 output 全文
 * 及 record 的 errorMessage / skipReason 中的 site-llm-<id> 一并掩为 site-llm。
 *
 * 用 delete 而不是解构剔除：解构出的未使用变量会被 eslint 的
 * no-unused-vars 报出来（该规则默认 ignoreRestSiblings=false）。
 */
const SITE_LLM_PROVIDER_RE = /site-llm-\d+/g

function maskSiteLlmProvider(text: string): string {
  return text.replace(SITE_LLM_PROVIDER_RE, "site-llm")
}

/** 递归掩码报告 JSON 所有字符串里的 site-llm-<id>（各层嵌套同理，掩码在精简删除之前执行） */
function sanitizeReportProvider(value: unknown): unknown {
  if (typeof value === "string") return maskSiteLlmProvider(value)
  if (Array.isArray(value)) return value.map(sanitizeReportProvider)
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = sanitizeReportProvider(v)
    return out
  }
  return value
}

/**
 * 精简报告：删顶层诊断/统计字段，只留 code review 消费需要的内容；
 * manifest 只保留 coverage 一个子字段（仍在原位置，其余 execution /
 * repository / input 等子字段删除）——已选/完成/失败/被排除的文件明细
 * 只在此处，删后 record.errorMessage 只剩计数与分类名。
 * coverage 条目内的 item_id / fingerprint 是 OCR 内部条目标识与内容
 * 指纹哈希，站内无人引用（详情页只取 path、诊断只取 classification /
 * reason），同一文件跨数组按 path 关联等价，故一并删除；条目其余键不动。
 * 掩码在精简前对全文做（provider 名等同理）。
 */
const STRIPPED_OUTPUT_FIELDS = ["llm", "summary", "tool_calls", "groups", "session_id", "retry_report", "manifest"]
const STRIPPED_COVERAGE_ENTRY_FIELDS = ["item_id", "fingerprint"]

function stripCoverageHashes(coverage: unknown): unknown {
  if (!coverage || typeof coverage !== "object" || Array.isArray(coverage)) return coverage
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(coverage as Record<string, unknown>)) {
    out[k] = Array.isArray(v)
      ? v.map((entry) => {
          if (!entry || typeof entry !== "object" || Array.isArray(entry)) return entry
          const copy = { ...(entry as Record<string, unknown>) }
          for (const key of STRIPPED_COVERAGE_ENTRY_FIELDS) delete copy[key]
          return copy
        })
      : v
  }
  return out
}

function sanitizeReportOutput(value: unknown): unknown {
  const masked = sanitizeReportProvider(value)
  if (!masked || typeof masked !== "object" || Array.isArray(masked)) return masked
  const rec = masked as Record<string, unknown>
  const manifest = rec.manifest
  const rawCoverage =
    manifest && typeof manifest === "object" && !Array.isArray(manifest)
      ? (manifest as Record<string, unknown>).coverage
      : undefined
  const coverage = rawCoverage === undefined ? undefined : stripCoverageHashes(rawCoverage)
  const out: Record<string, unknown> = { ...rec }
  for (const key of STRIPPED_OUTPUT_FIELDS) delete out[key]
  if (coverage !== undefined) out.manifest = { coverage }
  return out
}

function stripInternalFields(record: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = { ...record }
  delete safe.reportPath
  delete safe.llmConfigId
  delete safe.mainAuthorName
  delete safe.mainAuthorEmail
  delete safe.authorsJson
  delete safe.authorJson
  delete safe.latestCommitterName
  for (const key of ["errorMessage", "skipReason"]) {
    const v = safe[key]
    if (typeof v === "string") safe[key] = maskSiteLlmProvider(v)
  }
  return safe
}

export const dynamic = "force-dynamic"

export async function GET(request: Request, ctx: RouteContext<"/reviews/commit/[commitId]">) {
  await requireReviewViewAccess()
  const { commitId } = await ctx.params

  if (!isFullCommitSha(commitId)) {
    return NextResponse.json(
      { error: "提交号格式不正确", message: "invalid_commit_id", commitId },
      { status: 404, headers: { "Retry-After": RETRY_AFTER, "Cache-Control": NO_CACHE } },
    )
  }

  // 查库/读报告段的异常统一转 JSON 500（带 NO_CACHE 与 Retry-After），
  // 不冒泡到 Next 默认的 HTML 错误页——自动化客户端靠轮询该地址，HTML 会让它把
  // 「服务端暂不可用」误判成永久错误。鉴权 redirect 在本 try 之外抛 NEXT_REDIRECT，
  // 不会被这里吞掉（上方 requireReviewViewAccess 一行不改）。
  try {
    const record = findLatestReviewByCommit(commitId)
    if (!record) {
      return NextResponse.json(
        { error: "未找到该提交对应的审核记录", message: "not_found", commitId },
        { status: 404, headers: { "Retry-After": RETRY_AFTER, "Cache-Control": NO_CACHE } },
      )
    }

    // 报告文件缺失/损坏/非对象时 output 为 null（共享读取：异步、限大小、校验路径与对象，失败留日志）；
    // 并精简为 code review 所需字段、掩码残留的 site-llm-<id>（见 sanitizeReportOutput）
    const output = sanitizeReportOutput(await readReportOutput(record.reportPath))

    const project = getDb()
      .select({ id: projects.id, name: projects.name })
      .from(projects)
      .where(eq(projects.id, record.projectId))
      .get()

    const message =
      record.status === "queued" ? "pending"
      : record.status === "running" ? "running"
      : record.status === "failed" ? "failed"
      : record.status === "skipped" ? "skipped"
      : output === null ? "report_unavailable"
      : null

    const headers: Record<string, string> = { "Cache-Control": NO_CACHE }
    if (record.status === "queued" || record.status === "running") {
      headers["Retry-After"] = RETRY_AFTER
    }

    return NextResponse.json(
      {
        record: stripInternalFields(record),
        project: project ?? null,
        output,
        message,
      },
      { headers },
    )
  } catch (e) {
    console.error("[reviews/commit] 查询提交 " + commitId + " 的审核记录失败:", e)
    return NextResponse.json(
      { error: "服务暂时不可用，请稍后重试", message: "internal_error", commitId },
      { status: 500, headers: { "Retry-After": RETRY_AFTER, "Cache-Control": NO_CACHE } },
    )
  }
}
