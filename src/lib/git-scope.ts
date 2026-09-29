import { runGit } from "@/lib/git"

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

/** 本次审核范围的提交数：from..to 计数（from==to 为 0）；仅有单提交时为 1；无法确定返回 null（best-effort，不抛错） */
export async function countScopeCommits(
  localPath: string,
  scope: ReviewScope,
): Promise<number | null> {
  const { from, to, commitSha } = scope
  try {
    if (from && to) {
      if (from === to) return 0
      const f = await resolveRef(localPath, from)
      const t = await resolveRef(localPath, to)
      if (!f || !t) return null
      return countRange(localPath, f, t)
    }
    if (commitSha) {
      if (!from) return 1
      const f = await resolveRef(localPath, from)
      if (!f) return null
      return countRange(localPath, f, commitSha)
    }
    return null
  } catch {
    return null
  }
}
