import { firstNonEmptyLine } from "@/lib/commit-info"

/** 单条提交展示项：sha 为完整 SHA（渲染时截取前 7 位），message 为提交信息第一非空行 */
export type CommitEntry = { sha: string; message: string }

/** 范围内提交列表快照：newest 为最新在前（≤5 条），oldest 为最早 1 条（仅 total>5 时有值） */
export type CommitLogSnapshot = { total: number; newest: CommitEntry[]; oldest: CommitEntry | null }

/** 解析入库的提交列表快照 JSON；NULL/空/解析失败/缺字段/total≤0 返回 null */
export function parseCommitLogSnapshot(raw: string | null | undefined): CommitLogSnapshot | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null
    const rec = parsed as Record<string, unknown>
    if (typeof rec.total !== "number" || !Number.isFinite(rec.total) || rec.total <= 0) {
      return null
    }
    if (!Array.isArray(rec.newest) || rec.newest.length === 0) return null
    const newest = rec.newest
      .map(parseEntry)
      .filter((e): e is CommitEntry => e !== null)
    if (newest.length === 0) return null
    const oldest = parseEntry(rec.oldest)
    return { total: Math.floor(rec.total), newest, oldest }
  } catch {
    return null
  }
}

function parseEntry(v: unknown): CommitEntry | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null
  const rec = v as Record<string, unknown>
  if (typeof rec.sha !== "string" || typeof rec.message !== "string") return null
  return { sha: rec.sha.slice(0, 64), message: rec.message.slice(0, 400) }
}

/** 解析 `git log/show --pretty=format:%H%x1e%B%x1f` 输出为提交条目（sha + 信息第一非空行）。
 *  \x1f 为记录分隔（提交间），\x1e 为字段分隔（sha 与 %B 之间）；提交信息含 \x1e/\x1f 属病态，容忍。 */
export function parseCommitLogEntries(raw: string): CommitEntry[] {
  return raw
    .split("\x1f")
    .map((chunk) => {
      const idx = chunk.indexOf("\x1e")
      if (idx < 0) return null
      const sha = chunk.slice(0, idx).trim()
      const message = firstNonEmptyLine(chunk.slice(idx + 1))
      return sha ? { sha, message } : null
    })
    .filter((e): e is CommitEntry => e !== null)
}

/** 展示分组：total ≤ 5 全列（head）；total > 5 取最新 4 条 + 省略行 + 最早 1 条；null → 页面隐藏整组 */
export function commitDisplayParts(snap: CommitLogSnapshot): {
  head: CommitEntry[]
  omitted: number
  tail: CommitEntry | null
} | null {
  const total = Math.max(1, Math.floor(snap.total))
  if (total <= 5) {
    return { head: snap.newest.slice(0, 5), omitted: 0, tail: null }
  }
  // 防御：total>5 但缺最早提交——展示现有最新条目，其余计入省略
  if (snap.oldest == null) {
    const head = snap.newest.slice(0, 5)
    return { head, omitted: Math.max(0, total - head.length), tail: null }
  }
  return { head: snap.newest.slice(0, 4), omitted: total - 5, tail: snap.oldest }
}
