import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { projects, reviewRecords } from "@/db/schema"
import { parseReportDetail, type ReportDetail } from "@/lib/report-detail"
import { parseCountsJson, type Counts } from "@/lib/ocr-stats"
import { parseCommitLogSnapshot, commitDisplayParts, type CommitEntry } from "@/lib/commit-log"
import { resolveCommitLinkTarget, commitBrowseUrl } from "@/lib/commit-links"
import { formatDurationMs, formatReviewBase } from "@/lib/format"
import { reviewScopeKind } from "@/lib/review-scope"
import { countLines, existingLineStart } from "@/lib/code-block"
import { ReportComments, type RenderedGroup } from "@/components/report-comments"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
} from "@/components/ui/table"
import { RetryButton } from "@/components/retry-button"
import { LocalTime } from "@/components/local-time"
import { StatsSummary } from "@/components/review-stats"
import { readFile } from "node:fs/promises"
import { maskSiteLlmProvider } from "@/lib/provider-mask"

function formatTokens(n: number | null): string {
  return n == null ? "-" : n.toLocaleString("zh-CN")
}

/** 匿名查看时对报告中的内部 provider id 做脱敏（与 /reviews/commit/[commitId] 的 provider 掩码一致） */
function maskReportDetail(detail: ReportDetail): ReportDetail {
  const mask = (s: string) => maskSiteLlmProvider(s)
  const maskComment = (c: ReportDetail["comments"][number]) => ({
    ...c,
    content: mask(c.content),
    existingCode: c.existingCode ? mask(c.existingCode) : null,
    suggestionCode: c.suggestionCode ? mask(c.suggestionCode) : null,
  })
  return {
    ...detail,
    meta: {
      ...detail.meta,
      message: detail.meta.message ? mask(detail.meta.message) : null,
    },
    comments: detail.comments.map(maskComment),
    groups: detail.groups.map((g) => ({ ...g, comments: g.comments.map(maskComment) })),
  }
}

function StatItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-sm font-medium">{value}</p>
    </div>
  )
}

/** 审核范围 ref：完整 SHA 且仓库有 web 入口时链接到平台 commit 页（新窗口）；否则纯文本 */
function RefCell({ commitTarget, label, value }: {
  commitTarget: ReturnType<typeof resolveCommitLinkTarget>
  label?: string
  value: string | null
}) {
  const href = commitBrowseUrl(commitTarget, value)
  if (!href) {
    return <span>{label ?? formatReviewBase(value)}</span>
  }
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="underline">
      {label ?? value}
    </a>
  )
}

function CommitRow({ entry }: { entry: CommitEntry }) {
  return (
    <p className="flex items-baseline gap-2 text-sm">
      <span className="w-16 shrink-0 font-mono text-muted-foreground">
        {entry.sha.slice(0, 7)}
      </span>
      <span className="min-w-0 break-words">
        {entry.message || <span className="text-muted-foreground">-</span>}
      </span>
    </p>
  )
}

export async function ReviewDetailView({
  record,
  signedIn,
  commitPage = false,
  commitHref,
}: {
  record: typeof reviewRecords.$inferSelect
  signedIn: boolean
  commitPage?: boolean
  commitHref?: string
}) {
  const project = getDb()
    .select({
      name: projects.name,
      gitUrl: projects.gitUrl,
      platform: projects.platform,
      deletedAt: projects.deletedAt,
    })
    .from(projects)
    .where(eq(projects.id, record.projectId))
    .get()
  // 推导 commit 浏览页链接：http(s) 仓库用 gitUrl；不可用/匿名时为 null（匿名不暴露 commit 链接）
  const commitTarget = signedIn && project ? resolveCommitLinkTarget(project) : null

  let detail: ReportDetail | null = null
  if (record.reportPath) {
    try {
      detail = parseReportDetail(JSON.parse(await readFile(record.reportPath, "utf8")))
      if (detail && !signedIn) detail = maskReportDetail(detail)
    } catch {
      detail = null
    }
  }

  const hasReport = record.status === "success" && detail !== null
  let groups: RenderedGroup[] = []
  if (hasReport && detail) {
    const highlight = !commitPage && detail.comments.some((c) => c.existingCode || c.suggestionCode)
      ? await import("@/components/shiki-code").then((module) => module.highlight, () => null)
      : null
    groups = await Promise.all(
      detail.groups.map(async (g) => ({
        path: g.path,
        comments: await Promise.all(
          g.comments.map(async (c) => ({
            ...c,
            existingHtml: highlight && c.existingCode
              ? await highlight(c.existingCode, c.path).catch(() => null)
              : null,
            suggestionHtml: highlight && c.suggestionCode
              ? await highlight(c.suggestionCode, c.path).catch(() => null)
              : null,
            existingLines: c.existingCode ? countLines(c.existingCode) : null,
            suggestionLines: c.suggestionCode ? countLines(c.suggestionCode) : null,
            existingLineStart: existingLineStart(c.existingCode, c.startLine, c.endLine),
          })),
        ),
      })),
    )
  }

  const severityCounts: Counts | null = detail?.severityCounts ?? parseCountsJson(record.severityCounts)
  const categoryCounts: Counts | null = detail?.categoryCounts ?? parseCountsJson(record.categoryCounts)
  const commitSnap = parseCommitLogSnapshot(record.commitsJson)
  const commitParts = commitSnap ? commitDisplayParts(commitSnap) : null
  // 范围形态由 review-scope 统一判定（区间 / 单提交），展示层不再各自拼条件
  const scopeKind = reviewScopeKind(record)
  // 匿名查看时隐藏内部 LLM 配置 id（provider 掩码与 /reviews/commit/[commitId] 一致）
  const displayErrorMessage =
    record.errorMessage && !signedIn ? maskSiteLlmProvider(record.errorMessage) : record.errorMessage
  const displaySkipReason =
    record.skipReason && !signedIn ? maskSiteLlmProvider(record.skipReason) : record.skipReason

  const statusLabel: Record<string, string> = {
    queued: "排队中",
    running: "审核中",
    success: "完成",
    failed: "失败",
    skipped: "跳过",
  }

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">
        审核记录 #{record.id}
        <Badge variant="outline" className="ml-3 align-middle">
          {statusLabel[record.status] ?? record.status}
        </Badge>
        {commitHref && (
          // commitHref 指向返回 JSON 的 Route Handler，须用原生 a 标签新开（参考 RefCell），
          // 不能用 next/link 做 SPA 导航（会按 RSC 载荷请求该路径、拿不到 JSON 页面）
          <a href={commitHref} target="_blank" rel="noopener noreferrer" className="ml-3 text-sm font-normal text-primary underline">
            按提交查看(JSON)
          </a>
        )}
      </h1>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">基本信息</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <Table>
            <TableBody>
              <TableRow>
                <TableHead className="w-32">项目</TableHead>
                <TableCell>{project?.name ?? record.projectId}</TableCell>
              </TableRow>
              <TableRow>
                <TableHead>触发方式</TableHead>
                <TableCell>{record.triggerType}</TableCell>
              </TableRow>
              <TableRow>
                <TableHead>分支</TableHead>
                <TableCell>{record.branch ?? "-"}</TableCell>
              </TableRow>
              <TableRow>
                <TableHead>范围</TableHead>
                <TableCell className="font-mono text-xs">
                  {scopeKind === "range" ? (
                    <>
                      <RefCell commitTarget={commitTarget} value={record.fromRef} />
                      {" → "}
                      {/* toRef 原样展示（不走 formatReviewBase 的首推文案），仅 SHA 加链接 */}
                      <RefCell commitTarget={commitTarget} value={record.toRef} label={record.toRef ?? "-"} />
                    </>
                  ) : record.commitSha ? (
                    // 单提交：只有目标提交，没有起点
                    <RefCell commitTarget={commitTarget} value={record.commitSha} />
                  ) : (
                    <>
                      <RefCell commitTarget={commitTarget} value={record.fromRef} />
                      {" → "}
                      <RefCell commitTarget={commitTarget} value={record.toRef} label={record.toRef ?? "-"} />
                    </>
                  )}
                </TableCell>
              </TableRow>
              {signedIn && (
                <TableRow>
                  <TableHead>提交人</TableHead>
                  <TableCell>
                    {record.mainAuthorName ?? "-"}
                    {record.mainAuthorEmail ? ` (${record.mainAuthorEmail})` : ""}
                  </TableCell>
                </TableRow>
              )}
              <TableRow>
                <TableHead>评论数</TableHead>
                <TableCell>{record.commentsCount ?? "-"}</TableCell>
              </TableRow>
              <TableRow>
                <TableHead>Session</TableHead>
                <TableCell className="font-mono text-xs">{record.ocrSessionUuid ?? "-"}</TableCell>
              </TableRow>
              <TableRow>
                <TableHead>重试来源</TableHead>
                <TableCell>{record.retryOfId ? `#${record.retryOfId}` : "-"}</TableCell>
              </TableRow>
              <TableRow>
                <TableHead>排队 / 开始 / 结束</TableHead>
                <TableCell className="text-xs">
                  {record.queuedAt ? <LocalTime utc={record.queuedAt} /> : "-"} /{" "}
                  {record.startedAt ? <LocalTime utc={record.startedAt} /> : "-"} /{" "}
                  {record.finishedAt ? <LocalTime utc={record.finishedAt} /> : "-"}
                </TableCell>
              </TableRow>
            </TableBody>
          </Table>
          {record.status === "failed" && displayErrorMessage && (
            <p className="text-sm text-destructive">失败原因: {displayErrorMessage}</p>
          )}
          {record.status === "success" && displayErrorMessage && (
            // partial：报告可用，但有文件未覆盖成功（OCR v1.14.6 起 partial 也非 0 退出）
            <p className="text-sm text-muted-foreground">提示: {displayErrorMessage}</p>
          )}
          {record.status === "skipped" && displaySkipReason && (
            <p className="text-sm text-muted-foreground">跳过原因: {displaySkipReason}</p>
          )}
          {!hasReport && (
            <StatsSummary
              severityRaw={severityCounts ? JSON.stringify(severityCounts) : null}
              categoryRaw={categoryCounts ? JSON.stringify(categoryCounts) : null}
            />
          )}
          {record.reportPath && !detail && (
            <p className="text-sm text-muted-foreground">报告数据不可用</p>
          )}
          {signedIn &&
            !project?.deletedAt &&
            (record.status === "failed" || record.status === "skipped") && (
              <RetryButton recordId={record.id} refreshOnSuccess={commitPage} />
            )}
          {project?.deletedAt && (
            <p className="text-sm text-muted-foreground">
              项目已删除（已归档）：历史审核记录与报告保留，但无法重试。
            </p>
          )}
        </CardContent>
      </Card>

      {commitParts && commitSnap && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">提交记录 ({commitSnap.total})</CardTitle>
          </CardHeader>
          <CardContent className="space-y-1">
            {commitParts.head.map((e, i) => (
              <CommitRow key={`${e.sha || i}`} entry={e} />
            ))}
            {commitParts.omitted > 0 && (
              <p className="text-left text-xs text-muted-foreground">
                ⋯ 已省略 {commitParts.omitted} 次提交记录 ⋯
              </p>
            )}
            {commitParts.tail != null && <CommitRow entry={commitParts.tail} />}
          </CardContent>
        </Card>
      )}

      {hasReport && detail && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">审核报告</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid gap-3 sm:grid-cols-3">
              <StatItem
                label="耗时"
                value={detail.tokens.elapsed ?? (detail.summary.elapsedMs ? formatDurationMs(detail.summary.elapsedMs) : "-")}
              />
              <StatItem label="审核文件" value={String(detail.summary.filesReviewed ?? "-")} />
              <StatItem label="工具调用" value={String(detail.summary.toolCallsTotal ?? "-")} />
            </div>
            {detail.meta.message && (
              <p className="rounded-md bg-muted p-3 text-xs text-muted-foreground">{detail.meta.message}</p>
            )}
            {detail.coverage && (
              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
                <StatItem label="已选文件" value={String(detail.coverage.selected)} />
                <StatItem label="完成" value={String(detail.coverage.completed)} />
                <StatItem label="复用" value={String(detail.coverage.reused)} />
                <StatItem label="失败" value={String(detail.coverage.failed)} />
                <StatItem label="豁免" value={String(detail.coverage.waived)} />
              </div>
            )}
            {signedIn && (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                <StatItem label="模型" value={detail.meta.model ?? "-"} />
                <StatItem label="输入 Tokens" value={formatTokens(detail.tokens.input)} />
                <StatItem label="输出 Tokens" value={formatTokens(detail.tokens.output)} />
                <StatItem label="缓存读取 Tokens" value={formatTokens(detail.tokens.cacheRead)} />
                <StatItem label="合计 Tokens" value={formatTokens(detail.tokens.total)} />
              </div>
            )}
            <div className="space-y-2">
              <h3 className="text-sm font-medium">评论 ({detail.comments.length})</h3>
              {detail.comments.length === 0 ? (
                <p className="text-sm text-muted-foreground">无评论</p>
              ) : (
                <ReportComments
                  groups={groups}
                  severityCounts={severityCounts ?? {}}
                  categoryCounts={categoryCounts ?? {}}
                />
              )}
            </div>
            {detail.files.length > 0 && (
              <div className="space-y-2">
                <h3 className="text-sm font-medium">文件清单 ({detail.files.length})</h3>
                <div className="flex flex-wrap gap-1.5">
                  {detail.files.map((f) => (
                    <span
                      key={f}
                      className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground"
                    >
                      {f}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  )
}
