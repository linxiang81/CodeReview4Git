import { NextResponse } from "next/server"
import { and, eq, inArray } from "drizzle-orm"
import { z } from "zod"
import { getDb } from "@/db"
import { projects, reviewRecords } from "@/db/schema"
import { requireAdmin, AuthError, nowIso } from "@/lib/auth"
import { findMissingConfigIds, replaceProjectNotifyConfigs } from "@/lib/notification-configs"
import { resolveProjectCreds } from "@/lib/git-connections"
import { testConnection, fetchProject, runGit, cloneProject } from "@/lib/git"
import { getReposDir } from "@/lib/data-dir"
import { ARCHIVED_PROJECT_MESSAGE } from "@/lib/project-deletion"
import { PROJECT_BUSY_MESSAGE, ProjectBusyError, withProjectLock } from "@/lib/project-lock"
import { branchNameSchema } from "@/lib/manual-review-schema"
import {
  SCHEDULE_SYNC_FAILED_WARNING,
  isValidScheduleCron,
  syncProjectSchedule,
  toErrorMessage,
} from "@/lib/scheduled-review"
import fs from "node:fs"
import path from "node:path"

async function guard() {
  try {
    await requireAdmin()
    return null
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
}

function busyResponse(e: unknown) {
  if (e instanceof ProjectBusyError) {
    return NextResponse.json({ error: PROJECT_BUSY_MESSAGE }, { status: 409 })
  }
  throw e
}

const patchSchema = z.object({
  name: z.string().min(1).max(64).optional(),
  defaultBranch: z.string().optional().nullable(),
  llmConfigId: z.number().int().positive().optional().nullable(),
  // 通知配置多选；空数组 = 不通知
  notifyConfigIds: z.array(z.number().int().positive()).max(20).optional(),
  status: z.enum(["active", "disabled"]).optional(),
  // 自动审核总开关（默认开启）；关闭后 push 与定时自动审核都不再发起，手动审核 / 重试不受影响
  codeReviewEnabled: z.boolean().optional(),
  // 定时审核配置（项目编辑弹窗第 3 步）
  scheduleEnabled: z.boolean().optional(),
  scheduleCron: z.string().max(120).optional().nullable(),
  scheduleBranch: z.string().max(128).optional().nullable(),
  // 项目级自定义提示词
  reviewPrompt: z.string().max(4000).optional().nullable(),
})

export async function PATCH(request: Request, ctx: RouteContext<"/api/projects/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const projectId = Number(id)
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "请求体格式错误" }, { status: 400 })
  }
  const parsed = patchSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues.map((i) => i.message).join("; ") },
      { status: 400 },
    )
  }
  const db = getDb()
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 })
  if (project.deletedAt) {
    return NextResponse.json({ error: ARCHIVED_PROJECT_MESSAGE }, { status: 409 })
  }
  // 仓库地址、连接、平台、凭据创建后一律锁定：改这些需要删除重建项目。
  // 出现这些字段直接报错（而不是静默忽略），避免调用方以为改成功了。
  const raw = body as Record<string, unknown>
  const locked = ["gitUrl", "gitConnectionId", "platform", "apiBaseUrl", "authType", "username", "password", "sshKey"]
  const offending = locked.filter((k) => raw[k] !== undefined)
  if (offending.length > 0) {
    return NextResponse.json(
      { error: `字段创建后不可修改: ${offending.join(", ")}` },
      { status: 400 },
    )
  }
  const {
    name,
    defaultBranch,
    llmConfigId,
    notifyConfigIds,
    status,
    codeReviewEnabled,
    scheduleEnabled,
    scheduleCron,
    scheduleBranch,
    reviewPrompt,
  } = parsed.data
  if (notifyConfigIds !== undefined) {
    const missing = findMissingConfigIds(notifyConfigIds, db)
    if (missing.length > 0) {
      return NextResponse.json(
        { error: `通知配置不存在: ${missing.join(", ")}` },
        { status: 400 },
      )
    }
  }
  // 定时配置合并校验：单字段更新也按合并后的最终状态校验
  const nextCron =
    scheduleCron === undefined ? (project.scheduleCron?.trim() || null) : (scheduleCron?.trim() || null)
  const nextBranch =
    scheduleBranch === undefined ? (project.scheduleBranch?.trim() || null) : (scheduleBranch?.trim() || null)
  const nextScheduleEnabled = scheduleEnabled ?? project.scheduleEnabled
  // 仅在最终启用定时审核时强校验：允许用户先把无效草稿关掉/保存其他字段
  if (nextScheduleEnabled) {
    if (!nextCron) return NextResponse.json({ error: "启用定时审核时必须填写 cron 表达式" }, { status: 400 })
    if (!isValidScheduleCron(nextCron)) {
      return NextResponse.json({ error: `cron 表达式无效: ${nextCron}` }, { status: 400 })
    }
    if (!nextBranch) return NextResponse.json({ error: "启用定时审核时必须指定审核分支" }, { status: 400 })
    const b = branchNameSchema.safeParse(nextBranch)
    if (!b.success) {
      return NextResponse.json(
        { error: `审核分支名无效: ${b.error.issues.map((i) => i.message).join("; ")}` },
        { status: 400 },
      )
    }
  }
  const nextReviewPrompt =
    reviewPrompt === undefined ? undefined : (reviewPrompt?.trim() ? reviewPrompt : null)

  const updates: Record<string, unknown> = {}
  if (name !== undefined) updates.name = name
  if (defaultBranch !== undefined) {
    const trimmedDefault = defaultBranch?.trim() || null
    if (trimmedDefault) {
      const b = branchNameSchema.safeParse(trimmedDefault)
      if (!b.success) {
        return NextResponse.json(
          { error: `默认分支名无效: ${b.error.issues.map((i) => i.message).join("; ")}` },
          { status: 400 },
        )
      }
      updates.defaultBranch = b.data
    } else {
      updates.defaultBranch = null
    }
  }
  if (llmConfigId !== undefined) updates.llmConfigId = llmConfigId
  if (status !== undefined) updates.status = status
  if (codeReviewEnabled !== undefined) updates.codeReviewEnabled = codeReviewEnabled
  if (scheduleEnabled !== undefined) updates.scheduleEnabled = scheduleEnabled
  if (scheduleCron !== undefined) updates.scheduleCron = nextCron
  if (scheduleBranch !== undefined) updates.scheduleBranch = nextBranch
  if (reviewPrompt !== undefined) updates.reviewPrompt = nextReviewPrompt
  const branchChanged =
    scheduleBranch !== undefined && (project.scheduleBranch?.trim() || null) !== nextBranch
  if (
    Object.keys(updates).length > 0 ||
    notifyConfigIds !== undefined ||
    codeReviewEnabled === false ||
    scheduleEnabled === false ||
    branchChanged
  ) {
    const applied = db.transaction((tx) => {
      // 事务内复核归档状态，避免与归档/删除并发时写入已删除项目或注册孤儿任务
      const current = tx
        .select({ deletedAt: projects.deletedAt })
        .from(projects)
        .where(eq(projects.id, projectId))
        .get()
      if (!current || current.deletedAt) return false
      if (Object.keys(updates).length > 0) {
        tx.update(projects).set(updates).where(eq(projects.id, projectId)).run()
      }
      const skipQueuedSchedule = (skipReason: string) => {
        tx.update(reviewRecords)
          .set({ status: "skipped", skipReason, finishedAt: nowIso() })
          .where(
            and(
              eq(reviewRecords.projectId, projectId),
              eq(reviewRecords.status, "queued"),
              eq(reviewRecords.triggerType, "schedule"),
            ),
          )
          .run()
      }
      if (codeReviewEnabled === false) {
        // 自动审核总开关关闭：push 与定时审核的排队记录都跳过；
        // 手动审核与重试（manual_* / retry）不受此开关影响，继续执行
        tx.update(reviewRecords)
          .set({ status: "skipped", skipReason: "code_review_disabled", finishedAt: nowIso() })
          .where(
            and(
              eq(reviewRecords.projectId, projectId),
              eq(reviewRecords.status, "queued"),
              inArray(reviewRecords.triggerType, ["push", "schedule"]),
            ),
          )
          .run()
      }
      if (scheduleEnabled === false) skipQueuedSchedule("schedule_disabled")
      if (branchChanged) skipQueuedSchedule("schedule_branch_changed")
      if (notifyConfigIds !== undefined) {
        replaceProjectNotifyConfigs(projectId, notifyConfigIds, tx)
      }
      return true
    })
    if (!applied) {
      return NextResponse.json({ error: ARCHIVED_PROJECT_MESSAGE }, { status: 409 })
    }
  }
  // 保存后同步定时调度（仅当本次改动了与调度相关的字段时；status 变化不影响调度结果）
  let scheduleWarning: string | null = null
  if (
    scheduleEnabled !== undefined ||
    scheduleCron !== undefined ||
    scheduleBranch !== undefined ||
    codeReviewEnabled !== undefined
  ) {
    try {
      await syncProjectSchedule(projectId)
    } catch (e) {
      scheduleWarning = SCHEDULE_SYNC_FAILED_WARNING
      console.error(`[schedule] 项目 ${projectId} 同步定时任务失败:`, toErrorMessage(e))
    }
  }
  return NextResponse.json({ ok: true, scheduleWarning })
}

export async function DELETE(request: Request, ctx: RouteContext<"/api/projects/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const projectId = Number(id)
  const db = getDb()
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 })

  // purge=1：彻底物理删除（含历史审核记录与报告文件）。
  // 仅供「取消创建」回滚使用，UI 的「删除」按钮不暴露这个入口。
  const url = new URL(request.url)
  if (url.searchParams.get("purge") === "1") {
    try {
      return await withProjectLock(projectId, async () => {
        // 先注销平台 webhook（用现有凭据）：项目行删掉后就再也注销不掉了，
        // 平台侧的 hook 会一直往这里投递。
        let hookWarning: string | null = null
        try {
          const { unregisterWebhook } = await import("@/lib/platforms")
          const hook = await unregisterWebhook(project)
          if (!hook.ok) hookWarning = hook.message
        } catch (e) {
          hookWarning = (e as Error).message
        }
        const { purgeProject } = await import("@/lib/project-deletion")
        const result = purgeProject(projectId, db)
        try {
          const { stopProjectSchedule } = await import("@/lib/scheduled-review")
          await stopProjectSchedule(projectId)
        } catch (e) {
          console.error(`[schedule] 停止项目 ${projectId} 定时任务失败:`, toErrorMessage(e))
        }
        if (project.localPath) {
          try {
            fs.rmSync(project.localPath, { recursive: true, force: true })
          } catch {
            // 目录删不掉不影响数据一致性
          }
        }
        return NextResponse.json({ ok: true, purged: true, hookWarning, ...result })
      })
    } catch (e) {
      return busyResponse(e)
    }
  }

  // 默认：归档式删除 —— 保留历史审核记录，只清理凭据 / webhook / 本地克隆目录
  const { archiveProject } = await import("@/lib/project-deletion")
  let result
  try {
    result = await archiveProject(projectId, db)
  } catch (e) {
    return busyResponse(e)
  }
  try {
    const { stopProjectSchedule } = await import("@/lib/scheduled-review")
    await stopProjectSchedule(projectId)
  } catch (e) {
    console.error(`[schedule] 停止项目 ${projectId} 定时任务失败:`, toErrorMessage(e))
  }
  return NextResponse.json({
    ok: true,
    archived: result.archived,
    hookWarning: result.hookWarning ?? null,
    dirWarning: result.dirWarning ?? null,
  })
}

export async function POST(request: Request, ctx: RouteContext<"/api/projects/[id]">) {
  const denied = await guard()
  if (denied) return denied
  const { id } = await ctx.params
  const projectId = Number(id)
  let body: { action?: string } = {}
  try {
    body = await request.json()
  } catch {
    // 允许空请求体
  }
  const db = getDb()
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) return NextResponse.json({ error: "项目不存在" }, { status: 404 })
  if (project.deletedAt) {
    return NextResponse.json({ error: ARCHIVED_PROJECT_MESSAGE }, { status: 409 })
  }
  // 凭据来自关联的 Git 连接；未绑定 / 已删除 / 解密失败 → 无法执行 git 操作。
  // 三种失败的原因不同（配置问题 vs 环境问题），提示也不同，故分开返回。
  const resolved = resolveProjectCreds(project)
  const creds =
    resolved.status === "ok"
      ? { usernameEnc: resolved.connection.usernameEnc, passwordEnc: resolved.connection.passwordEnc }
      : null
  if (body.action === "test-connection") {
    if (!creds) {
      return NextResponse.json(
        { ok: false, message: resolved.status === "ok" ? "无可用凭据" : resolved.reason },
        { status: 400 },
      )
    }
    const result = await testConnection(project.gitUrl, creds)
    return NextResponse.json(result)
  }
  if (body.action === "fetch") {
    if (!project.localPath) return NextResponse.json({ ok: false, message: "项目未克隆" }, { status: 400 })
    if (!creds) {
      return NextResponse.json(
        { ok: false, message: resolved.status === "ok" ? "无可用凭据" : resolved.reason },
        { status: 400 },
      )
    }
    try {
      const result = await withProjectLock(projectId, () =>
        fetchProject(project.gitUrl, creds, project.localPath!),
      )
      return NextResponse.json(result)
    } catch (e) {
      return busyResponse(e)
    }
  }
  if (body.action === "clone") {
    if (project.localPath && fs.existsSync(path.join(project.localPath, ".git"))) {
      return NextResponse.json({ ok: true, message: "已克隆" })
    }
    if (!creds) {
      return NextResponse.json(
        { ok: false, message: resolved.status === "ok" ? "无可用凭据" : resolved.reason },
        { status: 400 },
      )
    }
    const destPath = path.join(getReposDir(), project.slug)
    try {
      const result = await withProjectLock(projectId, () =>
        cloneProject(project.gitUrl, creds, destPath),
      )
      let scheduleWarning: string | null = null
      if (result.ok) {
        db.update(projects).set({ localPath: destPath }).where(eq(projects.id, projectId)).run()
        try {
          await syncProjectSchedule(projectId)
        } catch (e) {
          // 同步失败不影响克隆结果；带调度字段的 PATCH 或重启时会重新同步
          scheduleWarning = SCHEDULE_SYNC_FAILED_WARNING
          console.error(`[schedule] 克隆后同步项目 ${projectId} 定时任务失败:`, toErrorMessage(e))
        }
      }
      return NextResponse.json({ ...result, scheduleWarning })
    } catch (e) {
      return busyResponse(e)
    }
  }
  if (body.action === "sync" && project.localPath) {
    const r = await runGit(["-C", project.localPath, "status", "--porcelain"])
    const head = await runGit(["-C", project.localPath, "rev-parse", "HEAD"])
    return NextResponse.json({
      ok: r.code === 0 && head.code === 0,
      head: head.stdout.trim() || null,
    })
  }
  return NextResponse.json({ error: "未知操作" }, { status: 400 })
}
