import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { projects, reviewRecords } from "@/db/schema"
import { getSessionUser } from "@/lib/auth"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { reportUrlPath } from "@/lib/notify"
import { RetryButton } from "@/components/retry-button"
import { LocalTime } from "@/components/local-time"
import { StatsSummary } from "@/components/review-stats"
import fs from "node:fs"
import { redirect } from "next/navigation"

export const dynamic = "force-dynamic"

export default async function ReviewDetailPage(props: { params: Promise<{ id: string }> }) {
  const me = await getSessionUser()
  if (!me) redirect("/login")
  const { id } = await props.params
  const recordId = Number(id)
  const db = getDb()
  const record = db.select().from(reviewRecords).where(eq(reviewRecords.id, recordId)).get()
  if (!record) {
    return <div className="p-6 text-muted-foreground">记录不存在</div>
  }
  const project = db.select().from(projects).where(eq(projects.id, record.projectId)).get()

  let outputSummary: { status?: string; message?: string; comments?: number; token?: number } | null = null
  if (record.reportPath) {
    try {
      const fs = await import("node:fs")
      const parsed = JSON.parse(fs.readFileSync(record.reportPath, "utf8"))
      outputSummary = {
        status: parsed.status,
        message: parsed.message,
        comments: parsed.summary?.comments,
        token: parsed.summary?.total_tokens,
      }
    } catch {
      outputSummary = null
    }
  }

  const reportUrl = project ? reportUrlPath(record, project) : null

  let rawOutput = "（无原始输出）"
  if (record.reportPath) {
    try {
      rawOutput = fs.readFileSync(record.reportPath, "utf8")
    } catch {
      rawOutput = "（无原始输出）"
    }
  }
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
      </h1>
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">基本信息</CardTitle>
          </CardHeader>
          <CardContent>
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
                    {record.commitSha ?? `${record.fromRef ?? "-"} → ${record.toRef ?? "-"}`}
                  </TableCell>
                </TableRow>
                <TableRow>
                  <TableHead>提交人</TableHead>
                  <TableCell>
                    {record.mainAuthorName ?? "-"}
                    {record.mainAuthorEmail ? ` (${record.mainAuthorEmail})` : ""}
                  </TableCell>
                </TableRow>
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
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="text-base">结果</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {record.status === "success" && reportUrl && (
              <a href={reportUrl} className="text-sm font-medium text-primary underline" target="_blank" rel="noreferrer">
                打开审核报告
              </a>
            )}
            {record.status === "skipped" && record.skipReason && (
              <p className="text-sm text-muted-foreground">跳过原因: {record.skipReason}</p>
            )}
            {record.status === "failed" && record.errorMessage && (
              <p className="text-sm text-destructive">失败原因: {record.errorMessage}</p>
            )}
            {outputSummary && (
              <div className="rounded-md bg-muted p-3 text-xs text-muted-foreground">
                <p>OCR 状态: {outputSummary.status ?? "-"}</p>
                <p>{outputSummary.message ?? ""}</p>
                <p>
                  评论 {outputSummary.comments ?? 0} 条 · tokens {outputSummary.token ?? 0}
                </p>
              </div>
            )}
            <StatsSummary severityRaw={record.severityCounts} categoryRaw={record.categoryCounts} />
            <RawOutput raw={rawOutput} />
            {(record.status === "failed" || record.status === "skipped") && (
              <RetryButton recordId={record.id} />
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  )
}

function RawOutput({ raw }: { raw: string }) {
  return (
    <details className="w-full">
      <summary className="cursor-pointer text-sm text-muted-foreground">原始 OCR 输出</summary>
      <pre className="mt-2 max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs">{raw}</pre>
    </details>
  )
}
