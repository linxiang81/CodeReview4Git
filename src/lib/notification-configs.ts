import { asc, eq, inArray } from "drizzle-orm"
import { getDb, type Db } from "@/db"
import {
  notificationConfigs,
  projectNotifyConfigs,
  systemNotifyConfigs,
} from "@/db/schema"
import { decryptSecret } from "@/lib/crypto"

export type NotifyPlatform = "dingtalk" | "feishu"

/** 系统位用途：report=周报（定时+手动），alert=LLM 失效告警 */
export type NotifyScope = "report" | "alert"

export type NotifyConfigRow = typeof notificationConfigs.$inferSelect

/** 已解密的、可直接用于发送的通知目标 */
export type ResolvedNotifyConfig = {
  id: number
  name: string
  platform: NotifyPlatform
  webhookUrl: string
  secret: string | null
}

/**
 * 列表页用的脱敏地址：只给主机名。
 * path 与 query 里带的是 access_token / 飞书 hook token 等凭据材料，
 * 连尾 6 位都不回显——主机名 + 名称 + 平台已足够区分配置。
 */
export function maskWebhookUrl(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return "(地址无法解析)"
  }
}

/** 对加密存储的 webhook 地址给出脱敏预览；解密失败时给出占位说明，不回显原文 */
export function previewWebhookUrl(enc: string): string {
  const url = safeDecrypt(enc)
  if (!url) return "(解密失败)"
  return maskWebhookUrl(url)
}

function safeDecrypt(enc: string): string | null {
  try {
    return decryptSecret(enc)
  } catch {
    return null
  }
}

/** 对已读出的行做解密；解密失败返回 null（不抛错，避免单条坏数据阻断整批推送） */
export function resolveNotifyConfigRow(row: NotifyConfigRow): ResolvedNotifyConfig | null {
  const webhookUrl = safeDecrypt(row.webhookUrlEnc)
  if (!webhookUrl) return null
  return {
    id: row.id,
    name: row.name,
    platform: row.platform,
    webhookUrl,
    secret: row.secretEnc ? safeDecrypt(row.secretEnc) : null,
  }
}

/** 读取并解密单条通知配置；解密失败返回 null（不抛错，避免单条坏数据阻断整批推送） */
export function resolveNotifyConfig(id: number, db: Db = getDb()): ResolvedNotifyConfig | null {
  const row = db
    .select()
    .from(notificationConfigs)
    .where(eq(notificationConfigs.id, id))
    .get()
  if (!row) return null
  return resolveNotifyConfigRow(row)
}

/** 列出全部通知配置（按 id 升序） */
export function listNotifyConfigs(db: Db = getDb()): NotifyConfigRow[] {
  return db.select().from(notificationConfigs).orderBy(asc(notificationConfigs.id)).all()
}

/**
 * 项目绑定的通知配置（含已停用的：停用项仍需在 UI 显示，避免静默清空绑定）。
 * 仅供 UI 展示；发送时应使用 listEnabledProjectNotifyConfigs。
 */
export function listProjectNotifyConfigs(projectId: number, db: Db = getDb()): NotifyConfigRow[] {
  return db
    .select({
      id: notificationConfigs.id,
      name: notificationConfigs.name,
      platform: notificationConfigs.platform,
      webhookUrlEnc: notificationConfigs.webhookUrlEnc,
      secretEnc: notificationConfigs.secretEnc,
      enabled: notificationConfigs.enabled,
      createdAt: notificationConfigs.createdAt,
    })
    .from(projectNotifyConfigs)
    .innerJoin(notificationConfigs, eq(projectNotifyConfigs.configId, notificationConfigs.id))
    .where(eq(projectNotifyConfigs.projectId, projectId))
    .orderBy(asc(notificationConfigs.id))
    .all()
}

/** 项目绑定的、处于启用状态的通知配置（发送用；已解密） */
export function listEnabledProjectNotifyConfigs(
  projectId: number,
  db: Db = getDb(),
): ResolvedNotifyConfig[] {
  return listProjectNotifyConfigs(projectId, db)
    .filter((c) => c.enabled)
    .map(resolveNotifyConfigRow)
    .filter((c): c is ResolvedNotifyConfig => c !== null)
}

/** 系统位绑定的通知配置（含已停用的，同上） */
export function listSystemNotifyConfigs(scope: NotifyScope, db: Db = getDb()): NotifyConfigRow[] {
  return db
    .select({
      id: notificationConfigs.id,
      name: notificationConfigs.name,
      platform: notificationConfigs.platform,
      webhookUrlEnc: notificationConfigs.webhookUrlEnc,
      secretEnc: notificationConfigs.secretEnc,
      enabled: notificationConfigs.enabled,
      createdAt: notificationConfigs.createdAt,
    })
    .from(systemNotifyConfigs)
    .innerJoin(notificationConfigs, eq(systemNotifyConfigs.configId, notificationConfigs.id))
    .where(eq(systemNotifyConfigs.scope, scope))
    .orderBy(asc(notificationConfigs.id))
    .all()
}

/** 系统位绑定的、处于启用状态的通知配置（发送用；已解密） */
export function listEnabledSystemNotifyConfigs(scope: NotifyScope, db: Db = getDb()): ResolvedNotifyConfig[] {
  return listSystemNotifyConfigs(scope, db)
    .filter((c) => c.enabled)
    .map(resolveNotifyConfigRow)
    .filter((c): c is ResolvedNotifyConfig => c !== null)
}

/** 在已开启的事务/执行器内全量替换项目通知绑定（空数组 = 不通知） */
export function replaceProjectNotifyConfigs(
  projectId: number,
  configIds: number[],
  db: Pick<Db, "delete" | "insert">,
): void {
  const ids = [...new Set(configIds)]
  db.delete(projectNotifyConfigs).where(eq(projectNotifyConfigs.projectId, projectId)).run()
  if (ids.length === 0) return
  db.insert(projectNotifyConfigs).values(ids.map((configId) => ({ projectId, configId }))).run()
}

/** 全量替换项目绑定的通知配置；空数组 = 不通知 */
export function setProjectNotifyConfigs(projectId: number, configIds: number[], db: Db = getDb()): void {
  db.transaction((tx) => replaceProjectNotifyConfigs(projectId, configIds, tx))
}

/** 全量替换系统位（report/alert）绑定的通知配置；空数组 = 不推送 */
export function setSystemNotifyConfigs(
  scope: NotifyScope,
  configIds: number[],
  db: Db = getDb(),
): void {
  const ids = [...new Set(configIds)]
  db.transaction((tx) => {
    tx.delete(systemNotifyConfigs).where(eq(systemNotifyConfigs.scope, scope)).run()
    if (ids.length === 0) return
    tx.insert(systemNotifyConfigs).values(ids.map((configId) => ({ scope, configId }))).run()
  })
}

/** 取项目已绑定的配置 id 列表（UI 初始化多选状态用） */
export function getProjectNotifyConfigIds(projectId: number, db: Db = getDb()): number[] {
  return db
    .select({ configId: projectNotifyConfigs.configId })
    .from(projectNotifyConfigs)
    .where(eq(projectNotifyConfigs.projectId, projectId))
    .orderBy(asc(projectNotifyConfigs.configId))
    .all()
    .map((r) => r.configId)
}

/** 取系统位已绑定的配置 id 列表 */
export function getSystemNotifyConfigIds(scope: NotifyScope, db: Db = getDb()): number[] {
  return db
    .select({ configId: systemNotifyConfigs.configId })
    .from(systemNotifyConfigs)
    .where(eq(systemNotifyConfigs.scope, scope))
    .orderBy(asc(systemNotifyConfigs.configId))
    .all()
    .map((r) => r.configId)
}

/** 通知配置是否被项目或系统位引用（删除前检查） */
export function isNotifyConfigInUse(configId: number, db: Db = getDb()): boolean {
  const byProject = db
    .select({ id: projectNotifyConfigs.projectId })
    .from(projectNotifyConfigs)
    .where(eq(projectNotifyConfigs.configId, configId))
    .get()
  if (byProject) return true
  const bySystem = db
    .select({ scope: systemNotifyConfigs.scope })
    .from(systemNotifyConfigs)
    .where(eq(systemNotifyConfigs.configId, configId))
    .get()
  return !!bySystem
}

/** 校验一组配置 id 是否都存在；返回不存在的 id 列表 */
export function findMissingConfigIds(configIds: number[], db: Db = getDb()): number[] {
  const ids = [...new Set(configIds)]
  if (ids.length === 0) return []
  const rows = db
    .select({ id: notificationConfigs.id })
    .from(notificationConfigs)
    .where(inArray(notificationConfigs.id, ids))
    .all()
  const found = new Set(rows.map((r) => r.id))
  return ids.filter((id) => !found.has(id))
}
