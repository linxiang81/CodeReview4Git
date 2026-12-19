import fs from "node:fs"
import path from "node:path"
import { and, eq } from "drizzle-orm"
import { getDb, type Db } from "@/db"
import { projectNotifyConfigs, projects, pushEvents, reviewRecords } from "@/db/schema"
import { nowIso } from "@/lib/auth"
import { cloneProject, fetchProject, makeWebhookSecret } from "@/lib/git"
import { getConnection, resolveCreds } from "@/lib/git-connections"
import { getReposDir } from "@/lib/data-dir"
import { withProjectLock } from "@/lib/project-lock"

/**
 * 项目删除语义：**归档式删除**。
 *
 * 为什么不是物理删：review_records.project_id / push_events.project_id
 * → projects(id) 的外键是 ON DELETE NO ACTION（实测：库里有审核记录时
 * DELETE FROM projects 直接报 FOREIGN KEY constraint failed）。
 * 所以要「保留历史审核结果」就必须保留一行项目记录，
 * 用 deleted_at 标记它已归档。
 *
 * 归档 = 注销平台 webhook + 解绑 Git 连接 + 解绑通知配置 + 标记 deleted_at
 *      + 删本地克隆目录；**保留**审核记录、报告文件、推送事件、项目名称。
 *
 * 无任何历史的项目（从没有过推送）直接物理删行，不留归档痕迹。
 */

export type ArchiveResult = {
  /** true = 保留归档行；false = 无历史，已物理删除 */
  archived: boolean
  /** 平台 webhook 注销失败（凭据失效 / 平台不可达） */
  hookWarning?: string
  /** 本地克隆目录删除失败（Windows 上 git 进程占用等） */
  dirWarning?: string
}

export type PurgeResult = {
  /** 被物理删除的审核记录 id */
  removedReviewIds: number[]
  /** 被物理删除的报告文件数 */
  removedReportFiles: number
}

/** 项目是否有历史（审核记录 / 推送事件）——决定归档还是物理删 */
export function projectHasHistory(projectId: number, db: Db = getDb()): boolean {
  const review = db
    .select({ id: reviewRecords.id })
    .from(reviewRecords)
    .where(eq(reviewRecords.projectId, projectId))
    .get()
  if (review) return true
  const push = db
    .select({ id: pushEvents.id })
    .from(pushEvents)
    .where(eq(pushEvents.projectId, projectId))
    .get()
  return !!push
}

/**
 * 归档式删除项目。
 *
 * **顺序不可调换**：先用现有凭据注销 webhook，再清凭据。否则一旦凭据先被
 * 清掉，webhook 就再也注销不掉（平台侧的 hook 会一直往这里投递）。
 */
export async function archiveProject(
  projectId: number,
  db: Db = getDb(),
): Promise<ArchiveResult> {
  return withProjectLock(projectId, () => archiveProjectLocked(projectId, db))
}

async function archiveProjectLocked(projectId: number, db: Db): Promise<ArchiveResult> {
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) throw new Error("项目不存在")
  if (project.deletedAt) throw new Error("项目已删除")

  const result: ArchiveResult = { archived: true }

  // 1) 先注销平台 webhook（必须用**现有凭据**）
  //    无论走归档还是物理删，这一步都不能省：项目行一旦删掉就再也注销不掉，
  //    平台侧的 hook 会一直往这里投递。
  try {
    const { unregisterWebhook } = await import("@/lib/platforms")
    const hookResult = await unregisterWebhook(project)
    if (!hookResult.ok) {
      // 注销失败 → 保留 webhookPlatformId，恢复时可再试一次
      result.hookWarning = hookResult.message
    }
  } catch (e) {
    result.hookWarning = (e as Error).message
  }

  // 2) 无任何历史 → 直接物理删行，不留归档痕迹（slug 立即释放）
  if (!projectHasHistory(projectId, db)) {
    purgeProject(projectId, db)
    removeLocalClone(project, result)
    return { ...result, archived: false }
  }

  const hookId = result.hookWarning ? project.webhookPlatformId : null

  // 3) 解绑 Git 连接 + 解绑通知配置
  //
  // 凭据现在只存在 git_connections 一处（projects 上不再有密文列），
  // 所以「清凭据」= 把 git_connection_id 置 NULL。
  //
  // 连接名留一份快照：连接被删后，恢复弹窗仍能告诉用户「原来用的是哪条连接」，
  // 否则用户只能凭印象重选——选错平台会让 webhook 注册到错误的平台。
  //
  // 顺序仍不可调换：必须先用现有凭据注销 webhook（第 1 步），再解绑连接——
  // 反了就再也注销不掉平台侧的 hook。
  const conn = project.gitConnectionId ? getConnection(project.gitConnectionId, db) : null
  db.update(projects)
    .set({
      gitConnectionId: null,
      archivedConnectionName: conn?.name ?? null,
      webhookSecret: null,
      webhookPlatformId: hookId,
      llmConfigId: null,
      localPath: null,
    })
    .where(eq(projects.id, projectId))
    .run()
  db.delete(projectNotifyConfigs).where(eq(projectNotifyConfigs.projectId, projectId)).run()

  // 4) 标记归档
  db.update(projects)
    .set({ deletedAt: nowIso(), status: "disabled" })
    .where(eq(projects.id, projectId))
    .run()

  // 5) 队列中排队的记录标为跳过：否则 worker 起来后拿 localPath=null
  //    把它标成失败，日志全是无意义的噪音
  db.update(reviewRecords)
    .set({ status: "skipped", skipReason: "project_deleted", finishedAt: nowIso() })
    .where(and(eq(reviewRecords.projectId, projectId), eq(reviewRecords.status, "queued")))
    .run()

  // 6) 最后删本地克隆目录（失败不阻断：状态已归档，数据一致性优先）
  removeLocalClone(project, result)

  return result
}

/** 删本地克隆目录；失败只记录告警，不阻断删除流程 */
function removeLocalClone(project: { localPath: string | null }, result: ArchiveResult): void {
  if (!project.localPath) return
  try {
    fs.rmSync(project.localPath, { recursive: true, force: true })
  } catch (e) {
    result.dirWarning = "本地目录删除失败（可手动清理）: " + (e as Error).message
  }
}

/**
 * 彻底物理删除：项目行 + 其审核记录 + 推送事件 + 对应的报告文件。
 *
 * **仅供「取消创建」回滚使用**；UI 的「删除」按钮绝不调用这个。
 */
export function purgeProject(projectId: number, db: Db = getDb()): PurgeResult {
  const records = db
    .select({ id: reviewRecords.id, reportPath: reviewRecords.reportPath })
    .from(reviewRecords)
    .where(eq(reviewRecords.projectId, projectId))
    .all()
  const removedReviewIds = records.map((r) => r.id)

  db.delete(reviewRecords).where(eq(reviewRecords.projectId, projectId)).run()
  db.delete(pushEvents).where(eq(pushEvents.projectId, projectId)).run()
  db.delete(projectNotifyConfigs).where(eq(projectNotifyConfigs.projectId, projectId)).run()
  db.delete(projects).where(eq(projects.id, projectId)).run()

  let removedReportFiles = 0
  for (const r of records) {
    if (!r.reportPath) continue
    try {
      if (fs.existsSync(r.reportPath)) {
        fs.rmSync(r.reportPath, { force: true })
        removedReportFiles += 1
      }
    } catch {
      // 报告文件删不掉不影响数据一致性（记录行已删，文件是孤儿）
    }
  }

  return { removedReviewIds, removedReportFiles }
}

export type RestoreInput = {
  /** 重新选择的 Git 连接 id（必填） */
  gitConnectionId: number
  llmConfigId?: number | null
  notifyConfigIds?: number[]
}

export type RestoreResult = {
  ok: boolean
  message: string
  /** 本地仓库是否已就绪 */
  cloned: boolean
  /** webhook 注册结果 */
  webhookRegistered: boolean
}

/**
 * 恢复已归档的项目。
 *
 * 归档时 Git 连接已解绑，**恢复必须重新选择一条连接**。
 * 步骤：绑定连接 → 换新的 webhook secret → 清 deleted_at / 置 active
 *      → 克隆（或复用残留目录）→ 注册 webhook → 补一次 fetch。
 */
export async function restoreProject(
  projectId: number,
  input: RestoreInput,
  db: Db = getDb(),
): Promise<RestoreResult> {
  return withProjectLock(projectId, () => restoreProjectLocked(projectId, input, db))
}

async function restoreProjectLocked(
  projectId: number,
  input: RestoreInput,
  db: Db,
): Promise<RestoreResult> {
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) throw new Error("项目不存在")
  if (!project.deletedAt) throw new Error("项目未被删除，无需恢复")

  const updates: Partial<typeof projects.$inferInsert> = {}

  // 连接必须存在；停用的连接也允许恢复（恢复后该项目同样拒跑新任务，
  // 与「连接停用 → 项目任务失败」的语义一致）
  const connection = getConnection(input.gitConnectionId, db)
  if (!connection) {
    return { ok: false, message: "Git 连接不存在", cloned: false, webhookRegistered: false }
  }
  const creds = resolveCreds(connection)
  if (!creds) {
    return { ok: false, message: "Git 连接凭据解密失败", cloned: false, webhookRegistered: false }
  }

  updates.gitConnectionId = connection.id
  // 平台与 API 地址跟随连接（项目侧是只读副本，恢复时重新对齐一次）
  updates.platform = connection.platform
  updates.apiBaseUrl = connection.apiBaseUrl
  updates.archivedConnectionName = null
  if (input.llmConfigId !== undefined) updates.llmConfigId = input.llmConfigId

  // 旧的 webhook secret 已随归档作废，重新生成
  updates.webhookSecret = makeWebhookSecret()
  updates.deletedAt = null
  updates.status = "active"

  db.update(projects).set(updates).where(eq(projects.id, projectId)).run()

  const restored = db.select().from(projects).where(eq(projects.id, projectId)).get()!

  // 重新绑定通知配置
  if (input.notifyConfigIds) {
    const { setProjectNotifyConfigs } = await import("@/lib/notification-configs")
    setProjectNotifyConfigs(projectId, input.notifyConfigIds, db)
  }

  // 克隆到原 slug 对应的目录
  const destPath = path.join(getReposDir(), restored.slug)
  const gitCreds = {
    usernameEnc: connection.usernameEnc,
    passwordEnc: connection.passwordEnc,
  }
  const clone = await cloneProject(restored.gitUrl, gitCreds, destPath)
  if (!clone.ok) {
    return {
      ok: false,
      message: `克隆失败: ${clone.message}`,
      cloned: false,
      webhookRegistered: false,
    }
  }
  db.update(projects).set({ localPath: destPath }).where(eq(projects.id, projectId)).run()

  // cloneProject 在目录已存在时直接返回「已存在」而不更新远端，
  // 所以恢复后必须补一次 fetch，否则本地仓库停留在删除前的旧状态。
  try {
    await fetchProject(restored.gitUrl, gitCreds, destPath)
  } catch {
    // fetch 失败不影响恢复（clone 已成功），后续可用「同步」按钮重试
  }

  // 重新注册 webhook
  let webhookRegistered = false
  let message = "恢复成功"
  try {
    const { syncWebhookForProject } = await import("@/lib/platforms")
    const hook = await syncWebhookForProject(projectId)
    webhookRegistered = hook.ok
    if (!hook.ok) message = `恢复成功，但 webhook 注册失败: ${hook.message}`
  } catch (e) {
    message = `恢复成功，但 webhook 注册异常: ${(e as Error).message}`
  }

  return { ok: true, message, cloned: true, webhookRegistered }
}

/** 项目是否已归档（已删除） */
export function isArchived(project: { deletedAt: string | null } | undefined | null): boolean {
  return !!project?.deletedAt
}

/** 归档项目的统一对外文案 */
export const ARCHIVED_PROJECT_MESSAGE = "项目已删除"