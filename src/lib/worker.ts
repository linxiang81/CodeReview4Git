import { spawn } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import os from "node:os"
import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { llmConfigs, projects, reviewRecords } from "@/db/schema"
import { nowIso } from "@/lib/auth"
import { ensureSiteProvider, providerNameFor } from "@/lib/ocr-config"
import { runGit, fetchProject } from "@/lib/git"
import { countScopeCommits, resolveRef, reviewScopeFromRecord, collectScopeCommitLog } from "@/lib/git-scope"
import { resolveFirstPushRange } from "@/lib/git-first-push"
import { isZeroSha } from "@/lib/webhook-adapters"
import { getReviewsDir } from "@/lib/data-dir"
import { pathToRepoDir } from "@/lib/slug"
import { getReviewTimeoutMinutes } from "@/lib/settings"
import { aggregateComments } from "@/lib/ocr-stats"
import { parseGitShowOutput } from "@/lib/commit-info"

type RepoLock = {
  queue: Promise<void>
}

const globalState = globalThis as typeof globalThis & {
  __cr4g_worker?: { running: boolean; wake?: () => void }
  __cr4g_repoLocks?: Map<number, RepoLock>
}

function repoLocks(): Map<number, RepoLock> {
  if (!globalState.__cr4g_repoLocks) globalState.__cr4g_repoLocks = new Map()
  return globalState.__cr4g_repoLocks
}

export function withRepoLock<T>(projectId: number, fn: () => Promise<T>): Promise<T> {
  const locks = repoLocks()
  let lock = locks.get(projectId)
  if (!lock) {
    lock = { queue: Promise.resolve() }
    locks.set(projectId, lock)
  }
  const result = lock.queue.then(fn)
  lock.queue = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

export function startWorker() {
  if (!globalState.__cr4g_worker) {
    globalState.__cr4g_worker = { running: false }
  }
  const state = globalState.__cr4g_worker
  if (!state.running) {
    state.running = true
    recoverInterrupted()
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
    const record = takeNextQueued()
    if (record) {
      try {
        await processRecord(record.id)
      } catch (e) {
        markFailed(record.id, `worker 异常: ${(e as Error).message}`)
      }
      continue
    }
    await waitForWake(state, 5000)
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

function takeNextQueued(): { id: number } | null {
  const db = getDb()
  const row = db
    .select({ id: reviewRecords.id })
    .from(reviewRecords)
    .where(eq(reviewRecords.status, "queued"))
    .orderBy(reviewRecords.id)
    .get()
  return row ?? null
}

function markFailed(recordId: number, message: string) {
  const db = getDb()
  db.update(reviewRecords)
    .set({ status: "failed", errorMessage: message, finishedAt: nowIso() })
    .where(eq(reviewRecords.id, recordId))
    .run()
}

async function processRecord(recordId: number) {
  const db = getDb()
  const record = db.select().from(reviewRecords).where(eq(reviewRecords.id, recordId)).get()
  if (!record) return
  const project = db.select().from(projects).where(eq(projects.id, record.projectId)).get()
  if (!project) {
    markFailed(recordId, "关联项目不存在")
    return
  }
  const dbNow = db
  dbNow.update(reviewRecords)
    .set({ status: "running", startedAt: nowIso() })
    .where(eq(reviewRecords.id, recordId))
    .run()

  try {
    await withRepoLock(project.id, async () => {
      await runReview(recordId, record, project)
    })
  } catch (e) {
    markFailed(recordId, `审核执行失败: ${(e as Error).message}`)
    return
  }

  await notifyIfDone(recordId)
}

async function notifyIfDone(recordId: number) {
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

  // fetch 更新对象
  const creds = {
    authType: project.authType,
    usernameEnc: project.usernameEnc,
    passwordEnc: project.passwordEnc,
    sshKeyEnc: project.sshKeyEnc,
  }
  const fetched = await fetchProject(project.gitUrl, creds, project.localPath)
  if (!fetched.ok) {
    markFailed(recordId, `git fetch 失败: ${fetched.message}`)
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
    const scope = reviewScopeFromRecord({ ...record, fromRef })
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

  // LLM 配置：将站点配置 upsert 为全局 OCR 配置中的独立 provider，并用 --provider/--model 选用
  let provider: string | null = null
  let llmModelName: string | null = null
  if (project.llmConfigId) {
    const llm = db.select().from(llmConfigs).where(eq(llmConfigs.id, project.llmConfigId)).get()
    if (llm) {
      if (!llm.enabled) {
        markFailed(recordId, `项目所选 LLM 配置「${llm.name}」已停用`)
        return
      }
      try {
        ensureSiteProvider({
          id: llm.id,
          name: llm.name,
          baseUrl: llm.baseUrl,
          apiKeyEnc: llm.apiKeyEnc,
          modelName: llm.modelName,
        })
      } catch (e) {
        markFailed(recordId, `写入 OCR 全局配置失败: ${(e as Error).message}`)
        return
      }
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

  const reviewsDir = getReviewsDir()
  const outputPath = path.join(reviewsDir, `${recordId}.json`)
  const timeoutMin = getReviewTimeoutMinutes()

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
    "4",
  ]
  if (record.triggerType === "manual_commit" && record.commitSha) {
    args.push("--commit", record.commitSha)
  } else if (fromRef && ocrToRef) {
    // 分支名可能只存在于远端跟踪引用（克隆后本地分支只有 HEAD）
    let fromEff = fromRef
    let toEff = ocrToRef
    if (record.triggerType === "manual_branch") {
      const rf = await resolveRef(project.localPath, fromRef)
      const rt = await resolveRef(project.localPath, ocrToRef)
      if (!rf || !rt) {
        markFailed(recordId, `无法解析分支引用: ${!rf ? fromRef : toRef}（fetch 后仍不存在）`)
        return
      }
      fromEff = rf
      toEff = rt
    }
    args.push("--from", fromEff, "--to", toEff)
  } else if (record.commitSha) {
    args.push("--commit", record.commitSha)
  } else {
    markFailed(recordId, "缺少审核范围（from/to 或 commit）")
    return
  }
  // 模型与 provider 单次覆盖：全局 config 的 custom_providers.model 优先级高于
  // OCR_LLM_MODEL/TOKEN 环境变量（实测），必须显式 --provider/--model 才能让
  // 「项目级 LLM 配置」（不同 Key/URL/模型）真实生效
  args.push("--provider", provider, "--model", llmModelName)

  const beforeSessions = listSessionFiles(project.localPath)
  const startedAt = Date.now()
  const result = await spawnOcr(args, timeoutMin)
  const elapsed = Date.now() - startedAt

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
    const sessionUuid = captureSessionUuid(outputJson, project.localPath, beforeSessions)
    const stats = aggregateComments(outputJson.comments)
    const ocrStatus = typeof outputJson.status === "string" ? outputJson.status : null
    const partialNote = summarizePartialFailure(outputJson)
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
        status: "success",
        commentsCount,
        severityCounts: JSON.stringify(stats.severity),
        categoryCounts: JSON.stringify(stats.category),
        ocrSessionUuid: sessionUuid,
        reportPath: outputPath,
        // partial 时退出码非 0，但报告可用：把失败详情留在 errorMessage 里，
        // 页面与通知据此提示"部分文件未覆盖"，而非当作整场失败。
        errorMessage: partialNote,
        finishedAt: nowIso(),
      })
      .where(eq(reviewRecords.id, recordId))
      .run()
    return
  }

  // 失败分类
  const combined = `${result.stderr}\n${result.stdout}\n${JSON.stringify(outputJson ?? {})}`
  const failure = classifyFailure(combined, result.code)
  markFailed(recordId, failure)
  if (failure.startsWith("LLM")) {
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

function listSessionFiles(localPath: string): { name: string; mtimeMs: number }[] {
  try {
    const dir = path.join(os.homedir(), ".opencodereview", "sessions", pathToRepoDir(localPath))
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
  if (!output) return null
  const manifest = output.manifest as Record<string, unknown> | undefined
  if (!manifest) return null
  const coverage = manifest.coverage as Record<string, unknown> | undefined
  if (!coverage) return null
  const failed = Array.isArray(coverage.failed) ? (coverage.failed as unknown[]) : []
  const selected = Array.isArray(coverage.selected) ? coverage.selected.length : 0
  if (failed.length === 0) return null
  const kinds = new Set<string>()
  for (const item of failed) {
    const cls = (item as Record<string, unknown> | undefined)?.classification
    if (typeof cls === "string" && cls) kinds.add(cls)
  }
  const detail = kinds.size > 0 ? `（${[...kinds].join(", ")}）` : ""
  return `部分文件审核失败：${failed.length}/${selected}${detail}`
}

function captureSessionUuid(
  output: Record<string, unknown>,
  localPath: string,
  before: { name: string; mtimeMs: number }[],
): string | null {
  const sid = output.session_id
  if (typeof sid === "string" && sid.length > 0) return sid
  // 兜底：扫描 sessions 目录新增/最新的 .jsonl
  const after = listSessionFiles(localPath)
  const beforeNames = new Set(before.map((b) => b.name))
  const fresh = after.filter((a) => !beforeNames.has(a.name))
  const pool = fresh.length > 0 ? fresh : after
  if (pool.length === 0) return null
  pool.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return pool[0].name.replace(/\.jsonl$/, "")
}

type OcrResult = { code: number | null; stdout: string; stderr: string; timedOut: boolean }

function spawnOcr(args: string[], timeoutMin: number): Promise<OcrResult> {
  return new Promise((resolve) => {
    const child = spawn("ocr", args, {
      shell: process.platform === "win32",
      env: { ...process.env },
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

export function classifyFailure(combined: string, exitCode: number | null): string {
  const text = combined.toLowerCase()
  if (/(401|403|unauthorized|forbidden|invalid api key|incorrect api key|authentication)/.test(text)) {
    return `LLM 认证失败（退出码 ${exitCode}），请检查 LLM 配置`
  }
  if (/(rate.?limit|429|quota)/.test(text)) {
    return `LLM 限流/配额不足（退出码 ${exitCode}）`
  }
  if (/(econnrefused|enotfound|etimedout|connection error|fetch failed|getaddrinfo)/.test(text)) {
    return `LLM 连接失败（退出码 ${exitCode}），请检查 LLM 地址与网络`
  }
  if (/(max.?tokens|token limit|context length)/.test(text)) {
    return `超出 LLM token 上限（退出码 ${exitCode}）`
  }
  if (/(not a git repository|fatal:)/.test(text)) {
    return `git/仓库错误（退出码 ${exitCode}）: ${firstLine(combined)}`
  }
  return `审核失败（退出码 ${exitCode}）: ${firstLine(combined)}`
}

function firstLine(text: string): string {
  const line = text.split("\n").map((l) => l.trim()).filter(Boolean)[0]
  return (line ?? "无输出").slice(0, 200)
}
