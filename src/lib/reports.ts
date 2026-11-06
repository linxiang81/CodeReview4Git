import { and, gte, lt } from "drizzle-orm"
import { getDb } from "@/db"
import { projects, pushEvents } from "@/db/schema"
import { getBaseUrl, getReportPeriod } from "@/lib/settings"
import {
  addDays,
  formatDay,
  resolvePushPeriod,
  type DateRange,
  type ReportMode,
} from "@/lib/report-range"

export type ReportAuthorStat = {
  name: string
  email: string
  pushes: number
  commits: number
  projects: string[]
}

export type RangeReport = {
  start: string
  end: string
  label: string
  totalPushes: number
  totalCommits: number
  authors: ReportAuthorStat[]
  generatedAt: string
}

/**
 * 实时聚合 [start, endExclusive) 区间内的 push 事件。
 * 口径：每条 push 计 1 次推送、累加其完整 commitCount；作者键 = pusherName|pusherEmail ∪ authorsJson 各项，
 * 每个作者键累加该 push 的完整 commitCount（保留历史重复计数语义）。
 */
export function aggregateRange(start: Date, endExclusive: Date): RangeReport {
  const db = getDb()
  const startIso = start.toISOString()
  const endIso = endExclusive.toISOString()
  const events = db
    .select({
      projectId: pushEvents.projectId,
      commitCount: pushEvents.commitCount,
      pusherName: pushEvents.pusherName,
      pusherEmail: pushEvents.pusherEmail,
      authorsJson: pushEvents.authorsJson,
    })
    .from(pushEvents)
    .where(and(gte(pushEvents.receivedAt, startIso), lt(pushEvents.receivedAt, endIso)))
    .all()
  const projectNames = new Map<number, string>(
    db.select({ id: projects.id, name: projects.name }).from(projects).all().map((p) => [p.id, p.name]),
  )
  const byAuthor = new Map<string, ReportAuthorStat>()
  let totalPushes = 0
  let totalCommits = 0
  for (const ev of events) {
    totalPushes += 1
    totalCommits += ev.commitCount ?? 0
    const projectName = projectNames.get(ev.projectId) ?? `#${ev.projectId}`
    const authors = safeParseAuthors(ev.authorsJson)
    const keys = new Set<string>()
    if (ev.pusherName || ev.pusherEmail) {
      keys.add(`${ev.pusherName ?? ""}|${ev.pusherEmail ?? ""}`)
    }
    for (const a of authors) keys.add(`${a.name}|${a.email}`)
    if (keys.size === 0) keys.add("未知|")
    for (const key of keys) {
      const [name, email] = key.split("|")
      const stat = byAuthor.get(key) ?? { name: name || "未知", email, pushes: 0, commits: 0, projects: [] }
      stat.pushes += 1
      stat.commits += ev.commitCount ?? 0
      if (!stat.projects.includes(projectName)) stat.projects.push(projectName)
      byAuthor.set(key, stat)
    }
  }
  const authors = [...byAuthor.values()].sort((a, b) => b.commits - a.commits || b.pushes - a.pushes)
  const startDay = formatDay(start)
  const endDay = formatDay(addDays(endExclusive, -1))
  return {
    start: startDay,
    end: endDay,
    label: `${startDay} ~ ${endDay}`,
    totalPushes,
    totalCommits,
    authors,
    generatedAt: new Date().toISOString(),
  }
}

function safeParseAuthors(json: string | null): { name: string; email: string }[] {
  if (!json) return []
  try {
    const parsed = JSON.parse(json)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function reportLink(mode: ReportMode, report: RangeReport): string {
  const base = getBaseUrl()
  if (mode === "custom") {
    return `${base}/reports?mode=custom&start=${report.start}&end=${report.end}`
  }
  return `${base}/reports?mode=${mode}&date=${report.start}`
}

/** 聚合指定区间并推送到系统级通知渠道，返回聚合结果（不落库）。 */
export async function pushRangeNotification(range: { mode: ReportMode } & DateRange): Promise<RangeReport> {
  const report = aggregateRange(range.start, range.endExclusive)
  const { sendSystemNotification } = await import("@/lib/notify")
  const lines = [
    `**周期**: ${report.label}`,
    `**推送次数**: ${report.totalPushes}`,
    `**提交总数**: ${report.totalCommits}`,
    "",
    "**成员统计**（提交数/推送数/涉及项目）:",
    ...report.authors
      .slice(0, 15)
      .map(
        (a) =>
          `- ${a.name}${a.email ? ` (${a.email})` : ""}: ${a.commits} 提交 / ${a.pushes} 推送 / ${a.projects.join("、")}`,
      ),
    "",
    `详情: ${reportLink(range.mode, report)}`,
  ]
  const markdown = lines.join("\n")
  const text = markdown.replace(/\*\*/g, "")
  await sendSystemNotification("report", `代码提交 ${report.label}`, markdown, text)
  return report
}

/** cron 定时推送：按 weekly_report_period 解析周期（触发时实时读取配置）。 */
export async function pushScheduledNotification(now: Date): Promise<RangeReport> {
  return pushRangeNotification({ mode: "week", ...resolvePushPeriod(now, getReportPeriod()) })
}
