import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { and, eq } from "drizzle-orm"
import { getDb } from "@/db"
import { llmConfigs, projects, reviewRecords } from "@/db/schema"
import { nowIso } from "@/lib/auth"
import { writeOcrHomeConfig, writeReviewPromptFile, providerNameFor } from "@/lib/ocr-config"
import {
  buildExtraHeadersEnv,
  buildSessionHeaderValue,
  OCR_SESSION_HEADER,
} from "@/lib/ocr-session-header"
import { runGit, fetchProject } from "@/lib/git"
import { resolveProjectCreds } from "@/lib/git-connections"
import { countScopeCommits, resolveRef, resolveCommitish, reviewScopeFromRecord, collectScopeCommitLog } from "@/lib/git-scope"
import { resolveFirstPushRange } from "@/lib/git-first-push"
import { reviewScopeKind } from "@/lib/review-scope"
import { isZeroSha } from "@/lib/webhook-adapters"
import { getReviewsDir, getOcrHomeDir, cleanupStaleOcrHomes } from "@/lib/data-dir"
import { pathToRepoDir } from "@/lib/slug"
import { getReviewConcurrency, getReviewLanguage, getReviewMaxParallel, getReviewTimeoutMinutes } from "@/lib/settings"
import { aggregateComments } from "@/lib/ocr-stats"
import { parseGitShowOutput } from "@/lib/commit-info"
import { diagnoseFromReport, diagnoseFromOutputText, readCoverageFailures } from "@/lib/ocr-diagnose"
import { normalizeFullCommitSha } from "@/lib/commit-dedup"
import { isProjectLocked, tryLockProject } from "@/lib/project-lock"

type WorkerState = {
  running: boolean
  wake?: () => void
  inFlight: number
  activeProjects: Set<number>
}

const globalState = globalThis as typeof globalThis & {
  __cr4g_worker?: WorkerState
}

export function startWorker() {
  if (!globalState.__cr4g_worker) {
    globalState.__cr4g_worker = {
      running: false,
      inFlight: 0,
      activeProjects: new Set(),
    }
  }
  const state = globalState.__cr4g_worker
  if (!state.running) {
    state.running = true
    recoverInterrupted()
    // 清掉上次进程被强杀时残留的 OCR_HOME 目录（正常路径都在 finally 里删掉了）
    cleanupStaleOcrHomes()
    void loop()
  }
}

export function notifyWorker() {
  globalState.__cr4g_worker?.wake?.()
}

function recoverInterrupted() {
  const db = getDb()
  const interrupted = db
    .select({ id: reviewRecords.id })
    .from(reviewRecords)
    .where(eq(reviewRecords.status, "running"))
    .all()
  for (const r of interrupted) {
    db.update(reviewRecords)
      .set({
        status: "failed",
        errorMessage: "服务重启导致审核中断，可重试",
        finishedAt: nowIso(),
      })
      .where(eq(reviewRecords.id, r.id))
      .run()
  }
}

async function loop() {
  const state = globalState.__cr4g_worker!
  for (;;) {
    schedule(state)
    await waitForWake(state, 5000)
  }
}

/** 有空槽就派发：项目已被审核或其他仓库操作占用时跳过，取最老的可用记录。 */
function schedule(state: WorkerState) {
  for (;;) {
    const limit = getReviewMaxParallel()
    if (state.inFlight >= limit) return
    const record = takeNextQueued(state)
    if (!record) return
    const release = tryLockProject(record.projectId)
    if (!release) {
      // takeNextQueued 已过滤锁占用；走到这里说明期间被占用，等下次唤醒
      return
    }
    state.activeProjects.add(record.projectId)
    state.inFlight += 1
    void runTask(record.id, record.projectId, state, release)
  }
}

async function runTask(
  recordId: number,
  projectId: number,
  state: WorkerState,
  release: () => void,
) {
  let shouldNotify = false
  try {
    shouldNotify = await processRecord(recordId)
  } catch (e) {
    markFailed(recordId, `worker 异常: ${(e as Error).message}`)
  } finally {
    // 先释放项目锁/槽位再发通知：通知走网络，不应阻塞同项目后续审核与仓库操作
    release()
    state.activeProjects.delete(projectId)
    state.inFlight -= 1
    notifyWorker()
  }
  if (shouldNotify) {
    try {
      await notifyIfDone(recordId)
    } catch (e) {
      console.error(`[notify] 记录 ${recordId} 通知发送失败`, e)
    }
  }
}

function waitForWake(state: { wake?: () => void }, ms: number): Promise<void> {
  return new Promise((resolve) => {
    let done = false
    const timer = setTimeout(() => {
      if (!done) {
        done = true
        state.wake = undefined
        resolve()
      }
    }, ms)
    state.wake = () => {
      if (!done) {
        done = true
        clearTimeout(timer)
        state.wake = undefined
        resolve()
      }
    }
  })
}

/**
 * 取最老的可用记录。项目被占用时只跳过该项目的记录，不阻塞其他项目；
 * 项目在跑期间其记录都不会被选中，因此持续入队也不会饿死更老的其他项目任务。
 */
export function pickNextQueued(
  rows: { id: number; projectId: number }[],
  activeProjects: Set<number>,
  locked: (projectId: number) => boolean,
): { id: number; projectId: number } | null {
  return (
    rows.find((r) => !activeProjects.has(r.projectId) && !locked(r.projectId)) ?? null
  )
}

function takeNextQueued(state: WorkerState): { id: number; projectId: number } | null {
  const db = getDb()
  const rows = db
    .select({ id: reviewRecords.id, projectId: reviewRecords.projectId })
    .from(reviewRecords)
    .where(eq(reviewRecords.status, "queued"))
    .orderBy(reviewRecords.id)
    .all()
  return pickNextQueued(rows, state.activeProjects, isProjectLocked)
}

function markFailed(recordId: number, message: string) {
  const db = getDb()
  db.update(reviewRecords)
    .set({ status: "failed", errorMessage: message, finishedAt: nowIso() })
    .where(eq(reviewRecords.id, recordId))
    .run()
}

async function processRecord(recordId: number): Promise<boolean> {
  const db = getDb()
  const record = db.select().from(reviewRecords).where(eq(reviewRecords.id, recordId)).get()
  if (!record) return false
  const project = db.select().from(projects).where(eq(projects.id, record.projectId)).get()
  if (!project) {
    markFailed(recordId, "关联项目不存在")
    return false
  }
  if (project.deletedAt) {
    markFailed(recordId, "项目已删除")
    return false
  }
  // 自动审核总开关控制 push 与 schedule；手动审核与重试照常执行
  if ((record.triggerType === "push" || record.triggerType === "schedule") && !project.codeReviewEnabled) {
    // 开关关闭后不再自动审核：已排队的自动审核记录直接跳过（不发送通知）
    db.update(reviewRecords)
      .set({ status: "skipped", skipReason: "code_review_disabled", finishedAt: nowIso() })
      .where(eq(reviewRecords.id, recordId))
      .run()
    return false
  }
  // 定时审核还被自身开关与分支配置约束（关闭/改分支后旧排队记录应跳过）
  if (record.triggerType === "schedule" && !project.scheduleEnabled) {
    db.update(reviewRecords)
      .set({ status: "skipped", skipReason: "schedule_disabled", finishedAt: nowIso() })
      .where(eq(reviewRecords.id, recordId))
      .run()
    return false
  }
  if (record.triggerType === "schedule" && record.branch !== project.scheduleBranch?.trim()) {
    db.update(reviewRecords)
      .set({ status: "skipped", skipReason: "schedule_branch_changed", finishedAt: nowIso() })
      .where(eq(reviewRecords.id, recordId))
      .run()
    return false
  }
  // 条件更新领取任务：若记录在 takeNextQueued 之后已被关闭开关/归档标为 skipped，
  // 这里 changes !== 1，直接放弃，避免执行一条已跳过的记录
  const claimed = db
    .update(reviewRecords)
    .set({ status: "running", startedAt: nowIso() })
    .where(and(eq(reviewRecords.id, recordId), eq(reviewRecords.status, "queued")))
    .run()
  if (claimed.changes !== 1) return false

  try {
    await runReview(recordId, record, project)
  } catch (e) {
    markFailed(recordId, `审核执行失败: ${(e as Error).message}`)
    return false
  }

  return true
}

async function notifyIfDone(recordId: number) {
  // 因开关关闭/配置变更而跳过的记录不发通知（其余 skipped 保持原有行为）
  const skipped = getDb()
    .select({ skipReason: reviewRecords.skipReason })
    .from(reviewRecords)
    .where(eq(reviewRecords.id, recordId))
    .get()
  if (
    skipped?.skipReason === "code_review_disabled" ||
    skipped?.skipReason === "schedule_disabled" ||
    skipped?.skipReason === "schedule_branch_changed"
  ) {
    return
  }
  try {
    const { sendReviewNotification } = await import("@/lib/notify")
    const results = await sendReviewNotification(recordId)
    for (const r of results) {
      console.log(`[notify] 记录 ${recordId}: ${r.ok ? "✓" : "✗"} ${r.message}`)
    }
  } catch {
    // 通知失败仅记日志，不影响审核结果
    console.error(`[notify] 记录 ${recordId} 通知发送失败`)
  }
}

/**
 * 解析审核记录的目标 commit 完整 SHA（供同 commit 去重比较）。
 * push 的 toRef 已是完整 SHA；手动来源的记录可能是短 SHA 或分支名，
 * 在 fetch 后从本地仓库解析（分支名会回退尝试 origin/<branch>）。失败返回 null。
 */
async function resolveTargetCommitSha(
  localPath: string,
  record: { triggerType: string; commitSha: string | null; toRef: string | null },
): Promise<string | null> {
  // 优先按 to_ref 解析：manual_branch（及其 retry）的 commitSha 只是入队时的
  // 快照，排队期间分支可能前进，OCR 实际审的是 fetch 后 to_ref 的最新 tip。
  if (record.toRef) {
    const directTo = normalizeFullCommitSha(record.toRef)
    if (directTo) return directTo
    const ref = await resolveRef(localPath, record.toRef)
    const sha = await resolveCommitish(localPath, ref ?? record.toRef)
    const normalized = normalizeFullCommitSha(sha)
    if (normalized) return normalized
  }
  const directCommit = normalizeFullCommitSha(record.commitSha)
  if (directCommit) return directCommit
  if (record.commitSha) {
    const ref = await resolveRef(localPath, record.commitSha)
    const sha = await resolveCommitish(localPath, ref ?? record.commitSha)
    const normalized = normalizeFullCommitSha(sha)
    if (normalized) return normalized
  }
  return null
}

async function runReview(
  recordId: number,
  record: typeof reviewRecords.$inferSelect,
  project: typeof projects.$inferSelect,
) {
  const db = getDb()

  if (!project.localPath || !fs.existsSync(path.join(project.localPath, ".git"))) {
    markFailed(recordId, "本地仓库不存在，请先克隆项目")
    return
  }

  // 凭据来自关联的 Git 连接。连接缺失 / 停用 → 直接判失败，不进 fetch。
  //
  // 检查顺序：先本地仓库是否存在，再看连接。连接停用是「配置问题」，
  // 失败原因要说清楚（否则用户只会看到 git fetch 失败这种笼统信息）。
  const resolved = resolveProjectCreds(project)
  if (resolved.status !== "ok") {
    markFailed(recordId, resolved.reason)
    return
  }
  if (!resolved.connection.enabled) {
    markFailed(recordId, "Git 连接已停用")
    return
  }
  const creds = {
    usernameEnc: resolved.connection.usernameEnc,
    passwordEnc: resolved.connection.passwordEnc,
  }

  // fetch 更新对象
  const fetched = await fetchProject(project.gitUrl, creds, project.localPath)
  if (!fetched.ok) {
    // 认证类错误多半是凭据被平台吊销 / 过期——git 的报错五花八门，
    // 不加这句提示，用户只会看到「Authentication failed」这种费解信息。
    const authIssue = /authentication failed|could not read username|401|403|invalid credentials/i.test(
      fetched.message,
    )
    markFailed(
      recordId,
      `git fetch 失败: ${fetched.message}` +
        (authIssue ? "（凭据可能已被平台吊销或过期，请在「Git 连接」页面更新）" : ""),
    )
    return
  }

  let fromRef = record.fromRef
  const toRef = record.toRef
  let ocrToRef = toRef
  const isFirstPush = (record.triggerType === "push" || record.triggerType === "retry") &&
    fromRef !== null && isZeroSha(fromRef) && toRef !== null
  if (isFirstPush) {
    const range = await resolveFirstPushRange(project.localPath, toRef, record.branch, project.defaultBranch)
    if (range.kind === "empty") {
      db.update(reviewRecords)
        .set({ status: "skipped", skipReason: "no_new_commits", commitCount: 0, finishedAt: nowIso() })
        .where(eq(reviewRecords.id, recordId))
        .run()
      return
    }
    fromRef = range.from
    ocrToRef = range.ocrTo
  }

  // 目标 commit id 落库（复用 commit_sha 列）：manual_commit / manual_branch
  // （及手动来源的 retry）记录里可能只有短 SHA 或分支名，fetch 后解析为完整 SHA，
  // 后续 push 的同 commit 去重才能按目标 commit id 命中。
  // push 的 to_ref 已是完整 SHA；push 重试也沿用 to_ref，不写 commit_sha。
  if (record.triggerType !== "push") {
    const targetSha = await resolveTargetCommitSha(project.localPath, record)
    const isPushStyleRetry =
      record.triggerType === "retry" &&
      record.commitSha === null &&
      normalizeFullCommitSha(record.toRef) !== null
    if (targetSha && !isPushStyleRetry && record.commitSha?.toLowerCase() !== targetSha) {
      db.update(reviewRecords)
        .set({ commitSha: targetSha })
        .where(eq(reviewRecords.id, recordId))
        .run()
      record = { ...record, commitSha: targetSha }
    }
  }

  // 空范围（如平台重发的测试事件 before==after）直接跳过
  if (fromRef && toRef && fromRef === toRef) {
    db.update(reviewRecords)
      .set({ status: "skipped", skipReason: "empty_range", commitCount: 0, finishedAt: nowIso() })
      .where(eq(reviewRecords.id, recordId))
      .run()
    return
  }

  // 采集本次范围的提交数（best-effort：失败留空，不影响审核流程）
  try {
    const commitCount = await countScopeCommits(project.localPath, {
      from: fromRef,
      to: toRef,
      commitSha: record.commitSha,
    })
    if (commitCount != null) {
      db.update(reviewRecords)
        .set({ commitCount })
        .where(eq(reviewRecords.id, recordId))
        .run()
    }
  } catch {
    // 采集失败忽略
  }

  // 采集范围内提交列表快照（best-effort：失败留空，不影响审核流程）
  try {
    const scope = reviewScopeFromRecord({ fromRef, toRef, commitSha: record.commitSha })
    const snap = scope ? await collectScopeCommitLog(project.localPath, scope) : null
    if (snap) {
      db.update(reviewRecords)
        .set({ commitsJson: JSON.stringify(snap) })
        .where(eq(reviewRecords.id, recordId))
        .run()
    }
  } catch {
    // 采集失败忽略
  }

  // push 触发时校验引用存在
  if (record.triggerType === "push" && !isFirstPush && fromRef && toRef) {
    const check = await runGit(["-C", project.localPath, "cat-file", "-e", `${toRef}^{commit}`])
    if (check.code !== 0) {
      markFailed(recordId, `目标提交 ${toRef?.slice(0, 8)} 不存在于本地仓库`)
      return
    }
  }

  // 全子模块提交判定（gitlink-only → 跳过）
  if (fromRef && toRef && (record.triggerType === "push" || isFirstPush)) {
    const diff = await runGit(["-C", project.localPath, "diff", "--raw", fromRef, toRef])
    if (diff.code === 0) {
      const lines = diff.stdout.split("\n").filter((l) => l.trim().length > 0)
      if (lines.length > 0 && lines.every((l) => l.split("\t")[0].includes("160000"))) {
        db.update(reviewRecords)
          .set({ status: "skipped", skipReason: "submodule_only", finishedAt: nowIso() })
          .where(eq(reviewRecords.id, recordId))
          .run()
        return
      }
    }
  }

  // 采集 tip 提交信息（best-effort：任何失败仅留空，不影响审核流程与后续失败分类）
  try {
    let tip = record.commitSha ?? record.toRef ?? null
    if (tip && record.triggerType === "manual_branch") {
      tip = await resolveRef(project.localPath, tip)
    }
    if (tip) {
      const show = await runGit([
        "-C",
        project.localPath,
        "show",
        "-s",
        "--pretty=format:%B%x1f%an%x1f%ae%x1f%cn%x1f%ce",
        tip,
      ])
      const info = show.code === 0 ? parseGitShowOutput(show.stdout) : null
      if (info) {
        db.update(reviewRecords)
          .set({
            latestCommitterName: info.committerName,
            latestCommitMessage: info.message || null,
          })
          .where(eq(reviewRecords.id, recordId))
          .run()
      }
    }
  } catch {
    // 采集失败忽略：推送消息「提交」行显示 "-"
  }

  // LLM 配置：校验并取出要用的配置行；真正写 OCR_HOME 放在 spawn 之前
  // （这之前还有若干校验会提前 return，早建目录会留下垃圾）。
  let provider: string | null = null
  let llmModelName: string | null = null
  let llmRow: typeof llmConfigs.$inferSelect | null = null
  if (project.llmConfigId) {
    const llm = db.select().from(llmConfigs).where(eq(llmConfigs.id, project.llmConfigId)).get()
    if (llm) {
      if (!llm.enabled) {
        markFailed(recordId, `项目所选 LLM 配置「${llm.name}」已停用`)
        return
      }
      llmRow = llm
      provider = providerNameFor(llm.id)
      llmModelName = llm.modelName
    } else {
      markFailed(recordId, "项目所选 LLM 配置不存在")
      return
    }
  } else {
    markFailed(recordId, "项目未配置审核用 LLM")
    return
  }

  // 真正启动 OCR 前再查一次开关（push/schedule 自动审核）：
  // 审核准备期间（git fetch 等）可能已被关闭；手动审核/重试不受影响
  const autoTrigger = record.triggerType === "push" || record.triggerType === "schedule"
  const gate = autoTrigger
    ? db
        .select({
          codeReviewEnabled: projects.codeReviewEnabled,
          scheduleEnabled: projects.scheduleEnabled,
          scheduleBranch: projects.scheduleBranch,
        })
        .from(projects)
        .where(eq(projects.id, project.id))
        .get()
    : null
  if (record.triggerType === "schedule" && gate && !gate.scheduleEnabled) {
    db.update(reviewRecords)
      .set({ status: "skipped", skipReason: "schedule_disabled", finishedAt: nowIso() })
      .where(eq(reviewRecords.id, recordId))
      .run()
    return
  }
  if (record.triggerType === "schedule" && gate && gate.scheduleBranch?.trim() !== record.branch) {
    db.update(reviewRecords)
      .set({ status: "skipped", skipReason: "schedule_branch_changed", finishedAt: nowIso() })
      .where(eq(reviewRecords.id, recordId))
      .run()
    return
  }
  if (autoTrigger && !gate?.codeReviewEnabled) {
    db.update(reviewRecords)
      .set({ status: "skipped", skipReason: "code_review_disabled", finishedAt: nowIso() })
      .where(eq(reviewRecords.id, recordId))
      .run()
    return
  }

  const reviewsDir = getReviewsDir()
  const outputPath = path.join(reviewsDir, `${recordId}.json`)
  const timeoutMin = getReviewTimeoutMinutes()
  const concurrency = getReviewConcurrency()

  const args = [
    "review",
    "--audience",
    "agent",
    "--repo",
    project.localPath,
    "--format",
    "json",
    "--output",
    outputPath,
    "--timeout",
    String(timeoutMin),
    "--concurrency",
    String(concurrency),
  ]
  // 范围形态由 review-scope 统一判定（与提交数统计、提交列表快照、三处展示层同源）：
  //  - 区间（from+to 都有值）→ --from/--to
  //  - 单提交（只有 commitSha）→ --commit（OCR 审该提交 vs 其父提交）
  const scopeKind = reviewScopeKind({ fromRef, toRef: ocrToRef, commitSha: record.commitSha })
  if (scopeKind === "commit") {
    args.push("--commit", record.commitSha!)
  } else if (scopeKind === "range") {
    // 分支名可能只存在于远端跟踪引用（克隆后本地分支只有 HEAD）
    let fromEff = fromRef!
    let toEff = ocrToRef!
    if (record.triggerType === "manual_branch") {
      const rf = await resolveRef(project.localPath, fromEff)
      const rt = await resolveRef(project.localPath, toEff)
      if (!rf || !rt) {
        markFailed(recordId, `无法解析分支引用: ${!rf ? fromEff : toEff}（fetch 后仍不存在）`)
        return
      }
      fromEff = rf
      toEff = rt
    } else {
      // commit 区间端点：先 rev-parse 成完整 SHA（短 SHA 存在歧义，且 OCR 报错
      // 难以定位到具体端点），并确认两端点确实存在于本地仓库
      const fromSha = await resolveCommitish(project.localPath, fromEff)
      if (!fromSha) {
        markFailed(recordId, `起始提交 ${fromEff.slice(0, 8)} 不存在于本地仓库`)
        return
      }
      const toSha = await resolveCommitish(project.localPath, toEff)
      if (!toSha) {
        markFailed(recordId, `目标提交 ${toEff.slice(0, 8)} 不存在于本地仓库`)
        return
      }
      fromEff = fromSha
      toEff = toSha
    }
    args.push("--from", fromEff, "--to", toEff)
  } else {
    markFailed(recordId, "缺少审核范围（from/to 或 commit）")
    return
  }
  // 模型与 provider 单次覆盖：全局 config 的 custom_providers.model 优先级高于
  // OCR_LLM_MODEL/TOKEN 环境变量（实测），必须显式 --provider/--model 才能让
  // 「项目级 LLM 配置」（不同 Key/URL/模型）真实生效
  args.push("--provider", provider, "--model", llmModelName)

  // 本次审核专属 OCR_HOME：config.json 与 sessions 都写在这里，不再碰
  // 全局 ~/.opencodereview。每个审核一个目录 = 天然隔离，将来并行不用改这层。
  // 审核结束（成功/失败/超时）统一在 finally 删除，避免残留。
  const ocrHome = getOcrHomeDir(recordId)
  const cleanupOcrHome = () => {
    try {
      fs.rmSync(ocrHome, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    } catch {
      // 清理失败不影响审核结果；目录留在 data/ocr-home 下便于排查
    }
  }

  try {
    const language = getReviewLanguage()
    if (!llmRow) {
      // 前面的分支已保证走到这里时一定选到了配置；留一道防线避免静默用错配置
      markFailed(recordId, "项目未配置审核用 LLM")
      return
    }
    try {
      writeOcrHomeConfig(ocrHome, llmRow, language)
    } catch (e) {
      markFailed(recordId, `写入 OCR 配置失败: ${(e as Error).message}`)
      return
    }
    // 项目级自定义提示词：写进本次审核专属 OCR_HOME，随后用 --background-file
    // 传入（避免 Windows shell:true 下多行/特殊字符的参数转义问题）
    try {
      const promptFile = writeReviewPromptFile(ocrHome, project.reviewPrompt)
      if (promptFile) args.push("--background-file", promptFile)
    } catch (e) {
      markFailed(recordId, `写入自定义提示词失败: ${(e as Error).message}`)
      return
    }

    // LLM 请求聚合：给本次审核的每一次 LLM 调用打上同一个 x-session-id，
    // 让网关侧按「一次完整审核」聚合（计费/配额/观测）。
    // 走 OCR_LLM_EXTRA_HEADERS 环境变量，按 spawn 传递，天然隔离、不串味。
    const sessionHeaderValue = buildSessionHeaderValue(recordId)
    const extraEnv: Record<string, string> = { OCR_HOME: ocrHome }
    try {
      extraEnv.OCR_LLM_EXTRA_HEADERS = buildExtraHeadersEnv({
        [OCR_SESSION_HEADER]: sessionHeaderValue,
      })
    } catch (e) {
      markFailed(recordId, `构造 LLM 聚合请求头失败: ${(e as Error).message}`)
      return
    }

    const beforeSessions = listSessionFiles(ocrHome, project.localPath)
    const result = await spawnOcr(args, timeoutMin, extraEnv)

    await finalizeOcrRun({
      recordId,
      project,
      localPath: project.localPath,
      result,
      outputPath,
      ocrHome,
      beforeSessions,
      timeoutMin,
    })
  } finally {
    cleanupOcrHome()
  }
}

type OcrRunContext = {
  recordId: number
  project: typeof projects.$inferSelect
  localPath: string
  result: OcrResult
  outputPath: string
  ocrHome: string
  beforeSessions: { name: string; mtimeMs: number }[]
  timeoutMin: number
}

/** 处理 OCR 进程结束后的报告：写库 / 失败诊断 / LLM 失效告警。 */
async function finalizeOcrRun(ctx: OcrRunContext): Promise<void> {
  const { recordId, project, localPath, result, outputPath, ocrHome, beforeSessions, timeoutMin } = ctx
  const db = getDb()

  if (result.timedOut) {
    markFailed(recordId, `审核超时（>${timeoutMin} 分钟），进程已终止`)
    return
  }

  const outputJson = readJsonSafe(outputPath)

  // OCR v1.14.6 起，partial（有文件因超时/供应商错误失败）也以非 0 退出，
  // 但报告已完整落盘。以 manifest 的 terminal_state 判定报告是否可用，
  // 而不是以退出码判定，避免丢掉已经生成的评论。
  const reportUsable = isUsableOcrReport(outputJson, result.code)
  if (reportUsable && outputJson) {
    const commentsCount = countComments(outputJson)
    const sessionUuid = captureSessionUuid(outputJson, ocrHome, localPath, beforeSessions)
    const stats = aggregateComments(outputJson.comments)
    const ocrStatus = typeof outputJson.status === "string" ? outputJson.status : null
    const partialNote = summarizePartialFailure(outputJson)
    const partial = isPartialOcrReport(outputJson)
    if (ocrStatus === "skipped") {
      const msg = typeof outputJson.message === "string" ? outputJson.message : "OCR 跳过"
      db.update(reviewRecords)
        .set({
          status: "skipped",
          skipReason: `ocr: ${msg.slice(0, 120)}`,
          commentsCount,
          severityCounts: JSON.stringify(stats.severity),
          categoryCounts: JSON.stringify(stats.category),
          ocrSessionUuid: sessionUuid,
          reportPath: outputPath,
          errorMessage: partialNote,
          finishedAt: nowIso(),
        })
        .where(eq(reviewRecords.id, recordId))
        .run()
      return
    }
    db.update(reviewRecords)
      .set({
        status: partial ? "partial" : "success",
        commentsCount,
        severityCounts: JSON.stringify(stats.severity),
        categoryCounts: JSON.stringify(stats.category),
        ocrSessionUuid: sessionUuid,
        reportPath: outputPath,
        // partial 时报告可用但有文件未覆盖成功：状态记 partial，失败详情留在
        // errorMessage 里供页面与通知提示；无覆盖统计时给出兜底提示。
        errorMessage: partial ? (partialNote ?? "部分文件审核未完成") : null,
        finishedAt: nowIso(),
      })
      .where(eq(reviewRecords.id, recordId))
      .run()
    return
  }

  // 失败分类：优先读报告 JSON（retry_report / manifest.coverage / message），
  // 报告没有可用信息时才看进程输出。
  //
  // 为什么不再从 stderr "猜"：OCR 把成功提示 "[ocr] Results written to ..."
  // 打在 stderr 第一行，真因（Error: ...）在最后一行、或根本不在 stderr 里
  // （在报告 JSON 的 retry_report 里）。旧实现取第一行 → 把成功提示当失败原因，
  // 用户看到的是「审核失败（退出码 1）: [ocr] Results written to .../105.json」。
  const combined = `${result.stderr}\n${result.stdout}`
  const diagnosis =
    diagnoseFromReport(outputJson) ?? diagnoseFromOutputText(combined, result.code)
  const failure = diagnosis.message
  markFailed(recordId, failure)
  if (diagnosis.llmFailure) {
    // LLM 失效：系统级渠道兜底告警
    try {
      const { sendSystemNotification } = await import("@/lib/notify")
      const { getBaseUrl } = await import("@/lib/settings")
      const base = getBaseUrl()
      const text = `项目「${project.name}」审核失败：${failure}\n详情: ${base}/reviews/${recordId}`
      await sendSystemNotification(
        "alert",
        "LLM 失效告警",
        `**LLM 失效告警**\n\n${text}`,
        text,
      )
    } catch {
      console.error("[alert] LLM 失效告警推送失败")
    }
  }
}

function listSessionFiles(
  ocrHome: string,
  localPath: string,
): { name: string; mtimeMs: number }[] {
  try {
    const dir = path.join(ocrHome, "sessions", pathToRepoDir(localPath))
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".jsonl"))
      .map((name) => ({ name, mtimeMs: fs.statSync(path.join(dir, name)).mtimeMs }))
  } catch {
    return []
  }
}

function readJsonSafe(p: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, unknown>
  } catch {
    return null
  }
}

function countComments(output: Record<string, unknown>): number {
  const summary = output.summary as Record<string, unknown> | undefined
  if (summary && typeof summary.comments === "number") return summary.comments
  const comments = output.comments
  if (Array.isArray(comments)) return comments.length
  return 0
}

/**
 * OCR 报告的可用性判定。
 *
 * OCR v1.14.6 改了退出码契约（`reviewManifestRequiresNonZeroExit`）：只要有任一
 * 文件因超时/供应商错误失败（partial），进程就以非 0 退出，即使报告已完整落盘。
 * v1.12.10 只有"全部失败"才非 0。站点把退出码直接当成功与否的依据
 * （`result.code === 0 && outputJson`），因此升级后部分文件超时会从 success
 * 变成 failed，而报告页要求 `status === "success"` 才渲染 —— 已经生成的评论
 * 会被整段丢弃。
 *
 * 判定规则：
 * - 退出码 0：报告可用（沿用升级前语义，不因 manifest 缺失而误判失败）；
 * - 退出码非 0：改看 manifest 的 terminal_state —— 非 "failed"（即
 *   complete / partial / skipped）说明报告已落盘可用，"failed" 表示什么都没
 *   覆盖到，报告无价值，仍按失败处理。
 */
export function isUsableOcrReport(
  output: Record<string, unknown> | null,
  exitCode: number | null,
): boolean {
  if (!output) return false
  if (exitCode === 0) return true
  const manifest = output.manifest as Record<string, unknown> | undefined
  const terminal = manifest?.terminal_state
  if (typeof terminal !== "string") return false
  return terminal !== "failed"
}

/** 从 OCR 报告里提取"部分失败"的摘要，供页面与通知展示 */
export function summarizePartialFailure(output: Record<string, unknown> | null): string | null {
  const { failed, selected, classifications } = readCoverageFailures(output)
  if (failed === 0) return null
  const detail = classifications.length > 0 ? `（${classifications.join(", ")}）` : ""
  return `部分文件审核失败：${failed}/${selected}${detail}`
}

/**
 * 是否为「部分完成」报告：顶层 status 或 manifest.terminal_state 为 partial，
 * 或覆盖统计存在失败文件。优先用结构化字段，避免覆盖统计缺失时误记完整成功。
 */
export function isPartialOcrReport(output: Record<string, unknown> | null): boolean {
  if (!output) return false
  if (output.status === "partial") return true
  const manifest = output.manifest as Record<string, unknown> | undefined
  if (manifest?.terminal_state === "partial") return true
  return summarizePartialFailure(output) !== null
}

function captureSessionUuid(
  output: Record<string, unknown>,
  ocrHome: string,
  localPath: string,
  before: { name: string; mtimeMs: number }[],
): string | null {
  const sid = output.session_id
  if (typeof sid === "string" && sid.length > 0) return sid
  // 兜底：扫描本次审核 OCR_HOME 下的 sessions 目录新增/最新的 .jsonl。
  // 注意这份目录在审核结束后会被清理，所以 session uuid 必须在清理前取出
  // （首选路径是上面的 output.session_id，报告里一定有）。
  const after = listSessionFiles(ocrHome, localPath)
  const beforeNames = new Set(before.map((b) => b.name))
  const fresh = after.filter((a) => !beforeNames.has(a.name))
  const pool = fresh.length > 0 ? fresh : after
  if (pool.length === 0) return null
  pool.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return pool[0].name.replace(/\.jsonl$/, "")
}

type OcrResult = { code: number | null; stdout: string; stderr: string; timedOut: boolean }

function spawnOcr(
  args: string[],
  timeoutMin: number,
  extraEnv: Record<string, string> = {},
): Promise<OcrResult> {
  return new Promise((resolve) => {
    const child = spawn("ocr", args, {
      shell: process.platform === "win32",
      env: { ...process.env, ...extraEnv },
      windowsHide: true,
    })
    let stdout = ""
    let stderr = ""
    let timedOut = false
    let settled = false

    // 结算一次：exit（进程终止即触发）与 close（stdio 全关才触发）取先；
    // shell 的孙子进程（如 git/LLM 子调用）会继承 stdio 管道，若只监听 close，
    // 杀掉直接子进程后管道仍被孙进程占用，promise 永不结算，队列卡死。
    const finish = (result: OcrResult) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const killTree = () => {
      if (process.platform === "win32" && child.pid) {
        // taskkill /T 终止整棵进程树（cmd → ocr → git/…），单杀 cmd 会留下孤儿持有管道
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        })
      } else {
        child.kill("SIGKILL")
      }
    }
    const timer = setTimeout(() => {
      timedOut = true
      killTree()
    }, (timeoutMin + 5) * 60 * 1000)
    child.stdout?.on("data", (d) => (stdout += String(d)))
    child.stderr?.on("data", (d) => (stderr += String(d)))
    child.on("error", (e) => {
      finish({ code: -1, stdout, stderr: `${stderr}\n${e.message}`, timedOut })
    })
    child.on("exit", (code) => {
      finish({ code, stdout, stderr, timedOut })
    })
    child.on("close", (code) => {
      finish({ code, stdout, stderr, timedOut })
    })
  })
}


