import Link from "next/link"
import { redirect } from "next/navigation"
import { and, asc, desc, eq, gte, lte, like, or, sql } from "drizzle-orm"
import { getDb } from "@/db"
import { projects, reviewRecords } from "@/db/schema"
import { getSessionUser } from "@/lib/auth"
import { isAnonymousViewAllowed } from "@/lib/settings"
import { anonymousReviewCutoff } from "@/lib/review-detail-access"
import { parsePagingParams } from "@/lib/paging"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DateRangeFilter } from "@/components/date-range-filter"
import { LocalTime } from "@/components/local-time"
import { CommentBreakdown } from "@/components/review-stats"
import { Pagination } from "@/components/pagination"
import { countScopeCommits } from "@/lib/git-scope"
import { formatDurationMs, formatReviewBase } from "@/lib/format"
import { maskSiteLlmProvider } from "@/lib/provider-mask"
import { formatReviewScope } from "@/lib/review-scope"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { cn } from "@/lib/utils"

export const dynamic = "force-dynamic"

const STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  running: "审核中",
  success: "完成",
  partial: "部分完成",
  failed: "失败",
  skipped: "跳过",
}

function statusVariant(status: string): "default" | "secondary" | "destructive" | "outline" {
  if (status === "success") return "default"
  if (status === "failed") return "destructive"
  if (status === "running") return "outline"
  return "secondary"
}

function reviewDuration(startedAt: string | null, finishedAt: string | null): string | null {
  if (!startedAt || !finishedAt) return null
  const start = Date.parse(startedAt)
  const end = Date.parse(finishedAt)
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return null
  return formatDurationMs(end - start)
}

export default async function ReviewsPage(props: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  const me = await getSessionUser()
  if (!me && !isAnonymousViewAllowed()) redirect("/login")
  const sp = await props.searchParams
  const from = sp.from || ""
  const to = sp.to || ""
  const fromUtc = sp.fromUtc || ""
  const toUtc = sp.toUtc || ""
  const author = sp.author || ""
  const projectId = sp.projectId || ""
  const status = sp.status || ""
  const paging = parsePagingParams(sp)

  const db = getDb()
  const conditions = []
  // 匿名仅允许查阅最近 7 天内的审核记录
  if (!me) conditions.push(gte(reviewRecords.createdAt, anonymousReviewCutoff()))
  if (fromUtc) conditions.push(gte(reviewRecords.createdAt, fromUtc))
  else if (from) conditions.push(gte(reviewRecords.createdAt, `${from}T00:00:00.000Z`))
  if (toUtc) conditions.push(lte(reviewRecords.createdAt, toUtc))
  else if (to) conditions.push(lte(reviewRecords.createdAt, `${to}T23:59:59.999Z`))
  // 匿名隐藏提交人列/筛选框后仍可能带 author 查询参数，直接忽略以免探测作者信息
  if (me && author) {
    const pat = `%${author}%`
    const authorCond = or(
      like(reviewRecords.mainAuthorName, pat),
      like(reviewRecords.mainAuthorEmail, pat),
      like(sql`coalesce(${reviewRecords.authorsJson}, '')`, pat),
    )
    if (authorCond) conditions.push(authorCond)
  }
  if (projectId) conditions.push(eq(reviewRecords.projectId, Number(projectId)))
  if (status) {
    const allowed = ["queued", "running", "success", "partial", "failed", "skipped"] as const
    const s = allowed.find((a) => a === status)
    if (s) conditions.push(eq(reviewRecords.status, s))
  }

  const where = conditions.length > 0 ? and(...conditions) : undefined
  const total = db
    .select({ c: sql<number>`count(*)` })
    .from(reviewRecords)
    .where(where)
    .get()?.c ?? 0
  const totalPages = Math.max(1, Math.ceil(total / paging.pageSize))
  const page = Math.min(paging.page, totalPages)
  const offset = (page - 1) * paging.pageSize

  const rows = db
    .select({
      id: reviewRecords.id,
      projectId: reviewRecords.projectId,
      projectName: projects.name,
      triggerType: reviewRecords.triggerType,
      fromRef: reviewRecords.fromRef,
      toRef: reviewRecords.toRef,
      commitSha: reviewRecords.commitSha,
      branch: reviewRecords.branch,
      mainAuthorName: reviewRecords.mainAuthorName,
      status: reviewRecords.status,
      skipReason: reviewRecords.skipReason,
      errorMessage: reviewRecords.errorMessage,
      commentsCount: reviewRecords.commentsCount,
      commitCount: reviewRecords.commitCount,
      severityCounts: reviewRecords.severityCounts,
      categoryCounts: reviewRecords.categoryCounts,
      ocrSessionUuid: reviewRecords.ocrSessionUuid,
      localPath: projects.localPath,
      createdAt: reviewRecords.createdAt,
      startedAt: reviewRecords.startedAt,
      finishedAt: reviewRecords.finishedAt,
    })
    .from(reviewRecords)
    .innerJoin(projects, eq(reviewRecords.projectId, projects.id))
    .where(where)
    .orderBy(desc(reviewRecords.id))
    .limit(paging.pageSize)
    .offset(offset)
    .all()

  // 历史记录（无持久化提交数）用本地仓库实时补算；计算失败/仓库缺失则不显示
  const commitCounts = await Promise.all(
    rows.map(async (r) => {
      if (r.commitCount != null) return r.commitCount
      if (!r.localPath) return null
      return countScopeCommits(r.localPath, {
        from: r.fromRef,
        to: r.toRef,
        commitSha: r.commitSha,
      })
    }),
  )

  // 排队位置：按 id 升序的第 N 位
  const queuedIds = db
    .select({ id: reviewRecords.id })
    .from(reviewRecords)
    .where(eq(reviewRecords.status, "queued"))
    .orderBy(asc(reviewRecords.id))
    .all()
    .map((r) => r.id)
  const queuePosition = new Map(queuedIds.map((id, idx) => [id, idx + 1]))

  // 项目下拉**保留**已删除项目并标注：历史审核记录仍需按已删项目筛选
  const projectOptions = db
    .select({ id: projects.id, name: projects.name, deletedAt: projects.deletedAt })
    .from(projects)
    .orderBy(asc(projects.id))
    .all()

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">审核记录</h1>
      <form className="flex flex-wrap items-end gap-3" method="get">
        <DateRangeFilter from={from} to={to} fromUtc={fromUtc} toUtc={toUtc} />
        {me && (
          <div className="space-y-1">
            <label className="text-xs text-muted-foreground" htmlFor="f-author">提交人（姓名/邮箱）</label>
            <Input id="f-author" name="author" placeholder="模糊匹配" defaultValue={author} className="h-9 w-44" />
          </div>
        )}
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" htmlFor="f-project">项目</label>
          <select
            id="f-project"
            name="projectId"
            defaultValue={projectId}
            className="h-9 rounded-md border border-input bg-transparent px-3 text-sm"
          >
            <option value="">全部</option>
            {projectOptions.map((p) => (
              <option key={p.id} value={String(p.id)}>
                {p.name}
                {p.deletedAt ? "（已删除）" : ""}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground" htmlFor="f-status">状态</label>
          <select
            id="f-status"
            name="status"
            defaultValue={status}
            className="h-9 rounded-md border border-input bg-transparent px-3 text-sm"
          >
            <option value="">全部</option>
            {Object.entries(STATUS_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
        <Button type="submit" size="sm" className="h-9">
          筛选
        </Button>
      </form>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>ID</TableHead>
              <TableHead>项目</TableHead>
              <TableHead>触发</TableHead>
              <TableHead>分支 / 范围</TableHead>
              {me && <TableHead>提交人</TableHead>}
              <TableHead>状态</TableHead>
              <TableHead>评论数</TableHead>
              <TableHead>评审时长</TableHead>
              <TableHead>创建时间</TableHead>
              <TableHead className="text-right">详情</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={me ? 10 : 9} className="text-center text-muted-foreground">
                  暂无记录
                </TableCell>
              </TableRow>
            )}
            {rows.map((r, i) => (
              <TableRow key={r.id} className={cn(r.status === "running" && "bg-accent/40")}>
                <TableCell>{r.id}</TableCell>
                <TableCell className="font-medium">{r.projectName}</TableCell>
                <TableCell>{r.triggerType}</TableCell>
                <TableCell className="font-mono text-xs">
                  <div>
                    {r.branch ?? "-"}
                    {commitCounts[i] != null && (
                      <span className="ml-1.5 text-muted-foreground">· {commitCounts[i]} 次提交</span>
                    )}
                  </div>
                  <div className="text-muted-foreground">
                    {formatReviewScope(r, true, formatReviewBase)}
                  </div>
                </TableCell>
                {me && <TableCell>{r.mainAuthorName ?? "-"}</TableCell>}
                <TableCell>
                  <div className="flex flex-col items-start gap-1">
                    <Badge variant={statusVariant(r.status)}>{STATUS_LABEL[r.status] ?? r.status}</Badge>
                    {r.status === "queued" && (
                      <span className="text-xs text-muted-foreground">
                        第 {queuePosition.get(r.id) ?? "-"} 位
                      </span>
                    )}
                    {r.skipReason && (
                      <span
                        className="text-xs text-muted-foreground"
                        title={me ? r.skipReason : maskSiteLlmProvider(r.skipReason)}
                      >
                        {(me ? r.skipReason : maskSiteLlmProvider(r.skipReason)).slice(0, 40)}
                      </span>
                    )}
                    {(r.status === "failed" || r.status === "partial") && r.errorMessage && (
                      <span
                        className={cn(
                          "max-w-[16rem] truncate text-xs",
                          r.status === "failed" ? "text-destructive" : "text-muted-foreground",
                        )}
                        title={me ? r.errorMessage : maskSiteLlmProvider(r.errorMessage)}
                      >
                        {(me ? r.errorMessage : maskSiteLlmProvider(r.errorMessage)).slice(0, 60)}
                      </span>
                    )}
                  </div>
                </TableCell>
                <TableCell>
                  <CommentBreakdown
                    total={r.commentsCount}
                    severityRaw={r.severityCounts}
                    categoryRaw={r.categoryCounts}
                  />
                </TableCell>
                <TableCell className="text-xs">
                  {reviewDuration(r.startedAt, r.finishedAt) ?? "-"}
                </TableCell>
                <TableCell className="text-xs">
                  <LocalTime utc={r.createdAt} />
                </TableCell>
                <TableCell className="text-right">
                  <Button variant="outline" size="sm" asChild>
                    <Link href={`/reviews/${r.id}`}>查看</Link>
                  </Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Pagination basePath="/reviews" page={page} pageSize={paging.pageSize} total={total} params={sp} />
    </div>
  )
}
