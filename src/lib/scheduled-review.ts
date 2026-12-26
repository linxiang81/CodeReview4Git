import fs from "node:fs"
import path from "node:path"
import cron from "node-cron"
import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { projects, reviewRecords } from "@/db/schema"
import { nowIso } from "@/lib/auth"
import { fetchProject, runGit } from "@/lib/git"
import { resolveProjectCreds } from "@/lib/git-connections"
import {
  findLatestEffectiveReviewForCommit,
  isEffectivelyReviewed,
  listSuccessfulAutoReviewsForBranch,
  normalizeFullCommitSha,
} from "@/lib/commit-dedup"
import { tryLockProject } from "@/lib/project-lock"

type ScheduledTask = ReturnType<typeof cron.schedule>

type ScheduleState = {
  tasks: Map<number, ScheduledTask>
  /** 按项目的串行队列：同步/停止调度操作依次执行，避免并发覆盖导致任务泄漏 */
  chains: Map<number, Promise<void>>
}

const globalState = globalThis as typeof globalThis & {
  __cr4g_projectSchedules?: ScheduleState
}

function state(): ScheduleState {
  if (!globalState.__cr4g_projectSchedules) {
    globalState.__cr4g_projectSchedules = { tasks: new Map(), chains: new Map() }
  }
  const st = globalState.__cr4g_projectSchedules
  if (!st.chains) st.chains = new Map()
  return st
}

/** 项目当前是否满足定时调度注册/执行前提（codeReviewEnabled 是自动审核总开关；status 只管 webhook） */
function isScheduleEligible(project: {
  deletedAt: string | null
  codeReviewEnabled: boolean
  scheduleEnabled: boolean
  scheduleCron: string | null
  scheduleBranch: string | null
}): boolean {
  if (project.deletedAt || !project.codeReviewEnabled || !project.scheduleEnabled) return false
  const expr = project.scheduleCron?.trim()
  if (!expr || !cron.validate(expr)) return false
  return !!project.scheduleBranch?.trim()
}

export const SCHEDULE_SYNC_FAILED_WARNING = "定时任务同步失败，请稍后重试或查看服务器日志"

/** 安全提取异常信息（仅用于服务端日志/内部处理，不直接透传给客户端） */
export function toErrorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

export function isValidScheduleCron(expr: string): boolean {
  return cron.validate(expr)
}

/** 按项目串行执行调度变更（同一项目的 sync/stop 不会交错） */
function withProjectScheduleLock<T>(projectId: number, fn: () => Promise<T>): Promise<T> {
  const st = state()
  const previous = st.chains.get(projectId) ?? Promise.resolve()
  const run = previous.catch(() => {}).then(fn)
  const settled = run.then(
    () => {},
    () => {},
  )
  st.chains.set(projectId, settled)
  void settled.then(() => {
    // 只清理自己入队的尾节点；后续又有新任务排队时保留
    if (st.chains.get(projectId) === settled) st.chains.delete(projectId)
  })
  return run
}

async function stopTaskUnlocked(projectId: number): Promise<void> {
  const tasks = state().tasks
  const task = tasks.get(projectId)
  if (!task) return
  tasks.delete(projectId)
  try {
    await task.stop()
  } catch {
    // 已停止/已销毁忽略
  }
  try {
    await task.destroy()
  } catch {
    // 忽略
  }
}

/** 销毁并移除某项目的定时任务 */
export function stopProjectSchedule(projectId: number): Promise<void> {
  return withProjectScheduleLock(projectId, () => stopTaskUnlocked(projectId))
}

/**
 * 重新同步某项目的定时任务：先停旧任务，再按数据库当前配置决定是否注册。
 *
 * 注意：status（接收 Webhook 推送）不参与判断；项目关闭自动审核或归档时
 * 不注册 task（DB 中的 cron/分支配置保留，重新启用后可恢复）。
 */
export function syncProjectSchedule(projectId: number): Promise<boolean> {
  return withProjectScheduleLock(projectId, async () => {
    await stopTaskUnlocked(projectId)
    const db = getDb()
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
    if (!project || !isScheduleEligible(project)) return false
    const expr = project.scheduleCron!.trim()
    const task = cron.schedule(
      expr,
      () => {
        void runScheduledReview(projectId).catch((e) => {
          console.error(`[schedule] 项目 ${projectId} 定时审核执行异常:`, (e as Error).message)
        })
      },
      { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone },
    )
    state().tasks.set(projectId, task)
    console.log(`[schedule] 项目 ${projectId} 定时审核调度已更新: ${expr}`)
    return true
  })
}

/** 启动时从数据库恢复全部项目的定时任务 */
export async function startProjectSchedules(): Promise<void> {
  const db = getDb()
  const rows = db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.scheduleEnabled, true))
    .all()
  for (const row of rows) {
    try {
      await syncProjectSchedule(row.id)
    } catch (e) {
      console.error(`[schedule] 项目 ${row.id} 恢复定时任务失败:`, (e as Error).message)
    }
  }
}

/** 解析远端跟踪分支 tip 的完整 SHA（严格使用 refs/remotes/origin/<branch>，避免命中陈旧本地分支） */
export async function resolveBranchTip(localPath: string, branch: string): Promise<string | null> {
  const r = await runGit([
    "-C",
    localPath,
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/remotes/origin/${branch}^{commit}`,
  ])
  if (r.code !== 0) return null
  return normalizeFullCommitSha(r.stdout.trim())
}

export async function isAncestor(localPath: string, ancestor: string, descendant: string): Promise<boolean> {
  const r = await runGit(["-C", localPath, "merge-base", "--is-ancestor", ancestor, descendant])
  return r.code === 0
}

export async function mergeBase(localPath: string, a: string, b: string): Promise<string | null> {
  const r = await runGit(["-C", localPath, "merge-base", a, b])
  if (r.code !== 0) return null
  return normalizeFullCommitSha(r.stdout.trim())
}

export type ScheduledScope = {
  fromRef: string | null
  toRef: string | null
  commitSha: string
  branch: string
}

/**
 * 计算定时审核范围。
 *
 * 返回 null 表示无需审核（如分支已与默认分支一致、基准就是 tip）。
 * - 增量基准：同项目同分支最近一次「自动审核来源完整成功」且为 tip 祖先的提交；
 * - 无基准时：默认分支（或未配置默认分支）走单提交模式（commitSha=tip）；
 *   特性分支用与默认分支的 merge-base 作区间起点，等于 tip 则跳过。
 */
export async function resolveScheduledRange(
  localPath: string,
  opts: { projectId: number; branch: string; defaultBranch: string | null; tip: string },
): Promise<ScheduledScope | null> {
  const { projectId, branch, defaultBranch, tip } = opts
  const candidates = listSuccessfulAutoReviewsForBranch(projectId, branch)
  for (const c of candidates) {
    if (c.sha === tip) return null
    if (await isAncestor(localPath, c.sha, tip)) {
      return { fromRef: c.sha, toRef: tip, commitSha: tip, branch }
    }
  }
  const trimmedDefault = defaultBranch?.trim() || null
  if (!trimmedDefault || branch === trimmedDefault) {
    return { fromRef: null, toRef: null, commitSha: tip, branch }
  }
  const base = await mergeBase(localPath, tip, `refs/remotes/origin/${trimmedDefault}`)
  if (!base) {
    // 默认分支远端引用不存在或与当前分支无共同祖先：退回单提交模式，保证能审到 tip
    return { fromRef: null, toRef: null, commitSha: tip, branch }
  }
  if (base === tip) return null
  return { fromRef: base, toRef: tip, commitSha: tip, branch }
}

/**
 * 执行一次定时审核 tick：在项目锁内 fetch、解析分支 tip、去重并计算范围，
 * 然后入队一条 triggerType=schedule 的 queued 记录并唤醒 worker。
 * 返回新建记录 id；跳过时返回 null。
 */
export async function runScheduledReview(projectId: number): Promise<number | null> {
  const release = tryLockProject(projectId)
  if (!release) {
    console.log(`[schedule] 项目 ${projectId} 正被占用，跳过本次定时审核`)
    return null
  }
  let recordId: number | null = null
  try {
    recordId = await runScheduledReviewLocked(projectId)
  } finally {
    release()
  }
  if (recordId !== null) {
    try {
      const { notifyWorker } = await import("@/lib/worker")
      notifyWorker()
    } catch {
      // worker 未运行由轮询兜底
    }
  }
  return recordId
}

async function runScheduledReviewLocked(projectId: number): Promise<number | null> {
  const db = getDb()
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project || !isScheduleEligible(project)) return null
  const branch = project.scheduleBranch!.trim()
  if (!project.localPath || !fs.existsSync(path.join(project.localPath, ".git"))) {
    console.warn(`[schedule] 项目 ${projectId} 本地仓库不存在，跳过定时审核`)
    return null
  }
  const resolved = resolveProjectCreds(project)
  if (resolved.status !== "ok" || !resolved.connection.enabled) {
    console.warn(`[schedule] 项目 ${projectId} Git 连接不可用，跳过定时审核`)
    return null
  }
  const creds = {
    usernameEnc: resolved.connection.usernameEnc,
    passwordEnc: resolved.connection.passwordEnc,
  }
  const fetched = await fetchProject(project.gitUrl, creds, project.localPath)
  if (!fetched.ok) {
    console.warn(`[schedule] 项目 ${projectId} fetch 失败，跳过定时审核: ${fetched.message}`)
    return null
  }
  const tip = await resolveBranchTip(project.localPath, branch)
  if (!tip) {
    console.warn(`[schedule] 项目 ${projectId} 远端分支不存在: ${branch}`)
    return null
  }
  const existing = findLatestEffectiveReviewForCommit(projectId, tip)
  if (existing && isEffectivelyReviewed(existing)) {
    console.log(`[schedule] 项目 ${projectId} 分支 ${branch} tip ${tip.slice(0, 8)} 已审核，跳过`)
    return null
  }
  const scope = await resolveScheduledRange(project.localPath, {
    projectId,
    branch,
    defaultBranch: project.defaultBranch,
    tip,
  })
  if (!scope) {
    console.log(`[schedule] 项目 ${projectId} 分支 ${branch} 无新提交，跳过`)
    return null
  }

  // fetch 期间配置可能被 PATCH 修改：插入前重新读库确认
  const fresh = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!fresh || !isScheduleEligible(fresh) || fresh.scheduleBranch?.trim() !== branch) {
    console.log(`[schedule] 项目 ${projectId} 配置已变化，取消本次定时审核入队`)
    return null
  }

  // 去重查询 + 插入放在同一事务中，避免与 webhook 入队交错
  const insertedId = db.transaction((tx) => {
    const again = findLatestEffectiveReviewForCommit(projectId, tip, tx)
    if (again && isEffectivelyReviewed(again)) return null
    const now = nowIso()
    const inserted = tx
      .insert(reviewRecords)
      .values({
        projectId,
        triggerType: "schedule",
        fromRef: scope.fromRef,
        toRef: scope.toRef,
        commitSha: scope.commitSha,
        branch: scope.branch,
        status: "queued",
        queuedAt: now,
        createdAt: now,
      })
      .run()
    return Number(inserted.lastInsertRowid)
  })
  if (insertedId === null) return null
  console.log(
    `[schedule] 项目 ${projectId} 定时审核已入队 record=${insertedId} branch=${branch} tip=${tip.slice(0, 8)}`,
  )
  return insertedId
}
