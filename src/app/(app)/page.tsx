import Link from "next/link"
import { redirect } from "next/navigation"
import { desc, eq, isNull, sql } from "drizzle-orm"
import { getDb } from "@/db"
import { projects, pushEvents, reviewRecords } from "@/db/schema"
import { getSessionUser } from "@/lib/auth"
import { isAnonymousViewAllowed } from "@/lib/settings"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { LocalTime } from "@/components/local-time"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"

export const dynamic = "force-dynamic"

export default async function DashboardPage() {
  // 匿名仅允许查看审核记录页面，不开放仪表盘
  const user = await getSessionUser()
  if (!user) redirect(isAnonymousViewAllowed() ? "/reviews" : "/login")
  const db = getDb()
  // 项目数只算未归档的（已删除的项目仍保留历史审核记录，但不再是「在管项目」）
  const projectCount =
    db
      .select({ c: sql<number>`count(*)` })
      .from(projects)
      .where(isNull(projects.deletedAt))
      .get()?.c ?? 0
  const queuedCount =
    db
      .select({ c: sql<number>`count(*)` })
      .from(reviewRecords)
      .where(eq(reviewRecords.status, "queued"))
      .get()?.c ?? 0
  const runningCount =
    db
      .select({ c: sql<number>`count(*)` })
      .from(reviewRecords)
      .where(eq(reviewRecords.status, "running"))
      .get()?.c ?? 0
  const pushCount = db.select({ c: sql<number>`count(*)` }).from(pushEvents).get()?.c ?? 0
  const commentSum =
    db.select({ s: sql<number>`coalesce(sum(comments_count), 0)` }).from(reviewRecords).get()?.s ?? 0

  const recent = db
    .select({
      id: reviewRecords.id,
      projectName: projects.name,
      branch: reviewRecords.branch,
      status: reviewRecords.status,
      commentsCount: reviewRecords.commentsCount,
      createdAt: reviewRecords.createdAt,
    })
    .from(reviewRecords)
    .innerJoin(projects, eq(reviewRecords.projectId, projects.id))
    .orderBy(desc(reviewRecords.id))
    .limit(8)
    .all()

  const statusLabel: Record<string, string> = {
    queued: "排队中",
    running: "审核中",
    success: "完成",
    partial: "部分完成",
    failed: "失败",
    skipped: "跳过",
  }

  const cards = [
    { title: "项目数", value: projectCount },
    { title: "排队中", value: queuedCount },
    { title: "审核中", value: runningCount },
    { title: "累计推送", value: pushCount },
    { title: "累计评论", value: commentSum },
  ]

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">仪表盘</h1>
      <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-5">
        {cards.map((c) => (
          <Card key={c.title}>
            <CardHeader className="pb-2">
              <CardTitle className="text-xs font-medium text-muted-foreground">{c.title}</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="text-2xl font-semibold">{c.value}</div>
            </CardContent>
          </Card>
        ))}
      </div>
      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
          <CardTitle className="text-base">最近审核</CardTitle>
          <Link href="/reviews" className="text-sm text-muted-foreground underline">
            查看全部
          </Link>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>ID</TableHead>
                <TableHead>项目</TableHead>
                <TableHead>分支</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>评论数</TableHead>
                <TableHead>创建时间</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {recent.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-center text-muted-foreground">
                    暂无记录
                  </TableCell>
                </TableRow>
              )}
              {recent.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <Link href={`/reviews/${r.id}`} className="underline">
                      #{r.id}
                    </Link>
                  </TableCell>
                  <TableCell>{r.projectName}</TableCell>
                  <TableCell>{r.branch ?? "-"}</TableCell>
                  <TableCell>
                    <Badge variant={r.status === "failed" ? "destructive" : r.status === "success" ? "default" : "secondary"}>
                      {statusLabel[r.status] ?? r.status}
                    </Badge>
                  </TableCell>
                  <TableCell>{r.commentsCount ?? "-"}</TableCell>
                  <TableCell className="text-xs">
                    <LocalTime utc={r.createdAt} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  )
}
