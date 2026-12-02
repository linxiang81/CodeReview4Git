import { runGit } from "@/lib/git"

type FirstPushRange =
  | { kind: "empty" }
  | { kind: "range"; from: string; ocrTo: string }

export async function resolveFirstPushRange(
  localPath: string,
  after: string,
  branch: string | null,
  defaultBranch: string | null,
): Promise<FirstPushRange> {
  if (!/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(after)) {
    throw new Error("首推目标提交 SHA 无效")
  }

  async function git(args: string[], error: string, env?: Record<string, string>) {
    const result = await runGit(["-C", localPath, ...args], env)
    if (result.code !== 0) throw new Error(error)
    return result.stdout.trim()
  }

  const tip = await git(["rev-parse", "--verify", `${after}^{commit}`], `目标提交 ${after.slice(0, 8)} 不存在于本地仓库`)
  const refs = await git(["for-each-ref", "--format=%(refname)", "refs/remotes/origin/"], "无法列出首推基准分支")
  const pushedRef = branch === null ? null : `refs/remotes/origin/${branch}`
  const candidates = refs.split(/\r?\n/).filter((ref) =>
    ref && ref !== "refs/remotes/origin/HEAD" && ref !== pushedRef,
  )
  const preferredRef = defaultBranch === null ? null : `refs/remotes/origin/${defaultBranch}`
  let preferredBase: string | undefined
  let closest: { base: string; count: number } | undefined
  for (const ref of candidates) {
    const result = await runGit(["-C", localPath, "merge-base", tip, ref])
    if (result.code === 1) continue
    if (result.code !== 0) throw new Error(`无法计算首推分支与 ${ref} 的共同祖先`)
    const base = result.stdout.trim()
    if (base === tip) return { kind: "empty" }
    if (ref === preferredRef) preferredBase = base
    const count = Number(await git(["rev-list", "--count", `${base}..${tip}`], "无法计算首推审核范围"))
    if (!closest || count < closest.count) closest = { base, count }
  }
  const base = preferredBase ?? closest?.base
  if (base) return { kind: "range", from: base, ocrTo: tip }

  // OCR 的区间模式需要共同祖先。使用相同文件树的临时提交，真实提交仍用于统计和展示。
  const env = {
    GIT_AUTHOR_NAME: "CodeReview4Git",
    GIT_AUTHOR_EMAIL: "review@localhost",
    GIT_AUTHOR_DATE: "1970-01-01T00:00:00Z",
    GIT_COMMITTER_NAME: "CodeReview4Git",
    GIT_COMMITTER_EMAIL: "review@localhost",
    GIT_COMMITTER_DATE: "1970-01-01T00:00:00Z",
  }
  const emptyTree = await git(["hash-object", "-w", "-t", "tree", "--stdin"], "无法写入首推审核的空树")
  const from = await git(["commit-tree", "--no-gpg-sign", emptyTree, "-m", "Empty review base"], "无法创建首推审核基准", env)
  const ocrTo = await git(["commit-tree", "--no-gpg-sign", `${tip}^{tree}`, "-p", from, "-m", "First push snapshot"], "无法创建首推审核快照", env)
  return { kind: "range", from, ocrTo }
}
