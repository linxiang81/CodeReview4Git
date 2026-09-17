import Link from "next/link"
import { redirect } from "next/navigation"
import { getSessionUser } from "@/lib/auth"
import { aggregateRange } from "@/lib/reports"
import { resolveRange, type ReportMode } from "@/lib/report-range"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { PushReportButton } from "@/components/push-report-button"
import { cn } from "@/lib/utils"

export const dynamic = "force-dynamic"

const TABS: { mode: ReportMode; label: string }[] = [
  { mode: "week", label: "周报" },
  { mode: "month", label: "月报" },
  { mode: "custom", label: "自定义" },
]

export default async function ReportsPage(props: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const me = await getSessionUser()
  if (!me) redirect("/login")
  const sp = await props.searchParams
  const range = resolveRange(sp, new Date())
  const report = aggregateRange(range.start, range.endExclusive)

  function tabHref(mode: ReportMode): string {
    if (mode === "custom") return `/reports?mode=custom&start=${range.startDay}&end=${range.endDay}`
    return `/reports?mode=${mode}&date=${range.startDay}`
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">工作报告</h1>
        {me.role === "admin" && !range.error && (
          <PushReportButton mode={range.mode} start={range.startDay} end={range.endDay} />
        )}
      </div>
      <p className="text-sm text-muted-foreground">
        实时聚合 push 事件，按「姓名+邮箱」统计提交与推送次数；周/月按服务器本地时区划分（周一至周日 / 自然月）。
      </p>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex h-9 items-center justify-center rounded-lg bg-muted p-1 text-muted-foreground">
          {TABS.map((t) => (
            <Link
              key={t.mode}
              href={tabHref(t.mode)}
              className={cn(
                "inline-flex items-center justify-center whitespace-nowrap rounded-md px-3 py-1 text-sm font-medium transition-all",
                range.mode === t.mode && "bg-background text-foreground shadow",
              )}
            >
              {t.label}
            </Link>
          ))}
        </div>

        {(range.mode === "week" || range.mode === "month") && (
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" asChild>
              <Link href={range.prevHref ?? "#"}>{range.mode === "week" ? "上一周" : "上一月"}</Link>
            </Button>
            {range.nextDisabled ? (
              <Button variant="outline" size="sm" disabled>
                {range.mode === "week" ? "下一周" : "下一月"}
              </Button>
            ) : (
              <Button variant="outline" size="sm" asChild>
                <Link href={range.nextHref ?? "#"}>{range.mode === "week" ? "下一周" : "下一月"}</Link>
              </Button>
            )}
          </div>
        )}

        {range.mode === "custom" && (
          <form method="get" action="/reports" className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="mode" value="custom" />
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground" htmlFor="r-start">
                开始日期
              </label>
              <Input id="r-start" type="date" name="start" defaultValue={range.startDay} className="h-9 w-40" />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground" htmlFor="r-end">
                结束日期
              </label>
              <Input id="r-end" type="date" name="end" defaultValue={range.endDay} className="h-9 w-40" />
            </div>
            <Button type="submit" size="sm" className="h-9">
              查询
            </Button>
          </form>
        )}
      </div>

      {range.error && (
        <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          查询参数无效：{range.error}（已回退到当前周）
        </div>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">{report.label}</CardTitle>
          <p className="text-xs text-muted-foreground">
            实时统计 · 截止 现在 · 推送 {report.totalPushes} 次 · 提交 {report.totalCommits} 个
          </p>
        </CardHeader>
        <CardContent>
          {report.authors.length === 0 ? (
            <p className="text-sm text-muted-foreground">该时间段无提交</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-4 font-medium">成员</th>
                  <th className="py-2 pr-4 font-medium">邮箱</th>
                  <th className="py-2 pr-4 font-medium">提交数</th>
                  <th className="py-2 pr-4 font-medium">推送数</th>
                  <th className="py-2 font-medium">涉及项目</th>
                </tr>
              </thead>
              <tbody>
                {report.authors.map((a) => (
                  <tr key={`${a.name}|${a.email}`} className="border-b last:border-0">
                    <td className="py-2 pr-4">{a.name}</td>
                    <td className="py-2 pr-4">{a.email || "-"}</td>
                    <td className="py-2 pr-4">{a.commits}</td>
                    <td className="py-2 pr-4">{a.pushes}</td>
                    <td className="py-2">{a.projects.join("、")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
