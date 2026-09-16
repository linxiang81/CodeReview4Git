import { redirect } from "next/navigation"
import { getSessionUser } from "@/lib/auth"
import { listWeeklyReports } from "@/lib/weekly"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { GenerateWeeklyButton } from "@/components/generate-weekly-button"

export const dynamic = "force-dynamic"

export default async function WeeklyPage() {
  const me = await getSessionUser()
  if (!me) redirect("/login")
  const reports = listWeeklyReports()

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">周报统计</h1>
        {me.role === "admin" && <GenerateWeeklyButton />}
      </div>
      <p className="text-sm text-muted-foreground">
        按自然周（周一至周日）统计推送与提交，按「姓名+邮箱」聚合；每周日 23:00 自动生成并推送系统级渠道。
      </p>
      {reports.length === 0 && (
        <Card>
          <CardContent className="py-8 text-center text-muted-foreground">
            暂无周报数据
          </CardContent>
        </Card>
      )}
      {reports.map((r) => (
        <Card key={r.weekStart}>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">{r.label}</CardTitle>
            <p className="text-xs text-muted-foreground">
              推送 {r.totalPushes} 次 · 提交 {r.totalCommits} 个 · 生成于{" "}
              {r.generatedAt.replace("T", " ").slice(0, 19)}
            </p>
          </CardHeader>
          <CardContent>
            {r.authors.length === 0 ? (
              <p className="text-sm text-muted-foreground">本周无提交</p>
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
                  {r.authors.map((a) => (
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
      ))}
    </div>
  )
}
