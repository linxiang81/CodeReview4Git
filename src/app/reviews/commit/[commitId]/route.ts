import { NextResponse } from "next/server"
import fs from "node:fs"
import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { projects } from "@/db/schema"
import {
  findLatestReviewByCommit,
  isFullCommitSha,
  requireReviewViewAccess,
} from "@/lib/review-detail-access"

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
 * 用 delete 而不是解构剔除：解构出的未使用变量会被 eslint 的
 * no-unused-vars 报出来（该规则默认 ignoreRestSiblings=false）。
 */
function stripInternalFields(record: Record<string, unknown>): Record<string, unknown> {
  const safe: Record<string, unknown> = { ...record }
  delete safe.reportPath
  delete safe.llmConfigId
  delete safe.mainAuthorName
  delete safe.mainAuthorEmail
  delete safe.authorsJson
  delete safe.authorJson
  delete safe.latestCommitterName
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

  const record = findLatestReviewByCommit(commitId)
  if (!record) {
    return NextResponse.json(
      { error: "未找到该提交对应的审核记录", message: "not_found", commitId },
      { status: 404, headers: { "Retry-After": RETRY_AFTER, "Cache-Control": NO_CACHE } },
    )
  }

  // 报告文件缺失或解析失败时 output 为 null（与 /api/reviews/[id] 的读法一致）
  let output: unknown = null
  if (record.reportPath && fs.existsSync(record.reportPath)) {
    try {
      output = JSON.parse(fs.readFileSync(record.reportPath, "utf8"))
    } catch {
      output = null
    }
  }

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
}
