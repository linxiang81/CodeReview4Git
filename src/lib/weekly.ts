import { and, eq, gte, lt } from "drizzle-orm"
import { getDb } from "@/db"
import { projects, pushEvents, systemSettings } from "@/db/schema"
import { getBaseUrl, SETTING_KEYS } from "@/lib/settings"

export type WeeklyAuthorStat = {
  name: string
  email: string
  pushes: number
  commits: number
  projects: string[]
}

export type WeeklyReport = {
  weekStart: string
  weekEnd: string
  label: string
  totalPushes: number
  totalCommits: number
  authors: WeeklyAuthorStat[]
  generatedAt: string
}

export function weekRange(date: Date): { start: Date; end: Date } {
  // 自然周：周一 ~ 周日（服务器本地时区）
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const day = d.getDay() === 0 ? 7 : d.getDay()
  const start = new Date(d)
  start.setDate(d.getDate() - (day - 1))
  const end = new Date(start)
  end.setDate(start.getDate() + 7)
  return { start, end }
}

function isoDay(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

export function aggregateWeekly(date: Date): WeeklyReport {
  const db = getDb()
  const { start, end } = weekRange(date)
  const startIso = start.toISOString()
  const endIso = end.toISOString()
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
  const byAuthor = new Map<string, WeeklyAuthorStat>()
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
  return {
    weekStart: isoDay(start),
    weekEnd: isoDay(new Date(end.getTime() - 1)),
    label: `${isoDay(start)} ~ ${isoDay(new Date(end.getTime() - 1))}`,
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

export function reportKey(report: WeeklyReport): string {
  return `weekly_report_${report.weekStart}`
}

export function saveWeeklyReport(report: WeeklyReport): void {
  const db = getDb()
  const key = reportKey(report)
  const row = db.select().from(systemSettings).where(eq(systemSettings.key, key)).get()
  const value = JSON.stringify(report)
  if (row) {
    db.update(systemSettings).set({ value }).where(eq(systemSettings.key, key)).run()
  } else {
    db.insert(systemSettings).values({ key, value }).run()
  }
}

export function listWeeklyReports(): WeeklyReport[] {
  const db = getDb()
  const rows = db.select().from(systemSettings).all()
  return rows
    .filter((r) => r.key.startsWith("weekly_report_") && r.value)
    .map((r) => JSON.parse(r.value!) as WeeklyReport)
    .sort((a, b) => (a.weekStart < b.weekStart ? 1 : -1))
}

export async function generateWeeklyReport(date: Date): Promise<WeeklyReport> {
  const report = aggregateWeekly(date)
  saveWeeklyReport(report)
  const { sendSystemNotification } = await import("@/lib/notify")
  const base = getBaseUrl()
  const lines = [
    `**周期**: ${report.label}`,
    `**推送次数**: ${report.totalPushes}`,
    `**提交总数**: ${report.totalCommits}`,
    "",
    "**成员统计**（提交数/推送数/涉及项目）:",
    ...report.authors.slice(0, 15).map((a) => `- ${a.name}${a.email ? ` (${a.email})` : ""}: ${a.commits} 提交 / ${a.pushes} 推送 / ${a.projects.join("、")}`),
    "",
    `详情: ${base}/weekly`,
  ]
  const markdown = lines.join("\n")
  const text = markdown.replace(/\*\*/g, "")
  await sendSystemNotification(`周报 ${report.label}`, markdown, text)
  return report
}

export { SETTING_KEYS }
