import { runGit } from "@/lib/git"
import { parseCommitLogEntries, type CommitEntry, type CommitLogSnapshot } from "@/lib/commit-log"
import { reviewScopeKind } from "@/lib/review-scope"

/** 解析引用为可用范围端点：先按原样，再按远端跟踪引用 origin/<ref>（分支名克隆后可能只存在于远端）；失败返回 null */
export async function resolveRef(localPath: string, ref: string): Promise<string | null> {
  const local = await runGit(["-C", localPath, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`])
  if (local.code === 0) return ref
  const remote = await runGit([
    "-C",
    localPath,
    "rev-parse",
    "--verify",
    "--quiet",
    `origin/${ref}^{commit}`,
  ])
  if (remote.code === 0) return `origin/${ref}`
  return null
}

/**
 * 把提交号解析为本地仓库里真实存在的 commit（返回完整 SHA）。
 *
 * 与 resolveRef 的区别：这里必须返回**完整 SHA**而不是原样 ref——
 * OCR 的 --from/--to 会对传入值做 merge-base 运算，短 SHA 在歧义时可能指到别的提交。
 * 失败返回 null（提交不存在 / 不是 commit / 仓库不可读）。
 */
export async function resolveCommitish(localPath: string, rev: string): Promise<string | null> {
  const r = await runGit(["-C", localPath, "rev-parse", "--verify", "--quiet", `${rev}^{commit}`])
  if (r.code !== 0) return null
  const sha = r.stdout.trim()
  // SHA-1 是 40 位，SHA-256 是 64 位
  return /^[0-9a-f]{40}$|^[0-9a-f]{64}$/i.test(sha) ? sha : null
}
/** 本次审核范围的提交列表采集范围：单提交或 from..to 区间 */
export type CommitLogScope =
  | { kind: "commit"; sha: string }
  | { kind: "range"; from: string; to: string }

/**
 * 从审核记录推导提交列表采集范围。
 *
 * 判定与 OCR 参数分支（worker）、提交数统计、展示层共用 review-scope 的规则：
 *  from+to → 区间（--from/--to）；否则有 commitSha → 单提交（--commit）；都无 → null。
 */
export function reviewScopeFromRecord(record: {
  fromRef: string | null
  toRef: string | null
  commitSha: string | null
}): CommitLogScope | null {
  const kind = reviewScopeKind(record)
  if (kind === "range") {
    return { kind: "range", from: record.fromRef!, to: record.toRef! }
  }
  if (kind === "commit") {
    return { kind: "commit", sha: record.commitSha! }
  }
  return null
}

/** 采集范围内提交列表快照（best-effort：内部 try/catch 不抛错，全有或全无，任一步失败返回 null） */
export async function collectScopeCommitLog(
  localPath: string,
  scope: CommitLogScope,
): Promise<CommitLogSnapshot | null> {
  try {
    if (scope.kind === "commit") {
      const show = await runGit([
        "-C",
        localPath,
        "show",
        "-s",
        "--pretty=format:%H%x1e%B",
        scope.sha,
      ])
      if (show.code !== 0) return null
      const entries = parseCommitLogEntries(show.stdout)
      if (entries.length === 0) return null
      return { total: 1, newest: [entries[0]], oldest: null }
    }
    const from = await resolveRef(localPath, scope.from)
    const to = await resolveRef(localPath, scope.to)
    if (!from || !to) return null
    const count = await runGit(["-C", localPath, "rev-list", "--count", `${from}..${to}`])
    if (count.code !== 0) return null
    const total = Number.parseInt(count.stdout.trim(), 10)
    if (!Number.isFinite(total) || total <= 0) return null
    const log = await runGit([
      "-C",
      localPath,
      "log",
      "-n",
      "5",
      "--pretty=format:%H%x1e%B%x1f",
      `${from}..${to}`,
    ])
    if (log.code !== 0) return null
    const newest = parseCommitLogEntries(log.stdout).slice(0, 5)
    if (newest.length === 0) return null
    let oldest: CommitEntry | null = null
    if (total > 5) {
      // 注意：--reverse 与 -n 组合时 -n 先生效（返回的是最新提交），取最早必须全量枚举取首行
      const rev = await runGit(["-C", localPath, "rev-list", "--reverse", `${from}..${to}`])
      if (rev.code !== 0) return null
      const firstSha = rev.stdout
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)[0]
      if (!firstSha) return null
      const show = await runGit([
        "-C",
        localPath,
        "show",
        "-s",
        "--pretty=format:%H%x1e%B",
        firstSha,
      ])
      if (show.code !== 0) return null
      oldest = parseCommitLogEntries(show.stdout)[0] ?? null
      if (!oldest) return null
    }
    return { total, newest, oldest }
  } catch {
    return null
  }
}

export type ReviewScope = {
  from: string | null
  to: string | null
  commitSha: string | null
}

async function countRange(localPath: string, from: string, to: string): Promise<number | null> {
  const r = await runGit(["-C", localPath, "rev-list", "--count", `${from}..${to}`])
  if (r.code !== 0) return null
  const n = Number.parseInt(r.stdout.trim(), 10)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/**
 * 本次审核范围的提交数。
 *
 * 判定与 OCR 参数分支、展示层共用 review-scope 的规则：
 *  - 区间（from+to 都有值）→ from..to 计数（from==to 为 0）
 *  - 单提交（只有 commitSha）→ 1
 * 无法确定返回 null（best-effort，不抛错）。
 */
export async function countScopeCommits(
  localPath: string,
  scope: ReviewScope,
): Promise<number | null> {
  const { from, to, commitSha } = scope
  try {
    const kind = reviewScopeKind({ fromRef: from, toRef: to, commitSha })
    if (kind === "range") {
      if (from === to) return 0
      const f = await resolveRef(localPath, from!)
      const t = await resolveRef(localPath, to!)
      if (!f || !t) return null
      return countRange(localPath, f, t)
    }
    if (kind === "commit") return 1
    return null
  } catch {
    return null
  }
}
