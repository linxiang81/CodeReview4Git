/** tip 提交信息采集与推送消息「提交」行渲染的纯函数（无 DB/git 依赖，便于单测） */

/** 取原始提交信息第一个非空行（trim），超长截断至 cap 字符加 …；无有效行返回 "" */
export function firstNonEmptyLine(raw: string, cap = 200): string {
  for (const line of raw.split(/\r\n|\r|\n/)) {
    const t = line.trim()
    if (t) return t.length > cap ? `${t.slice(0, cap)}…` : t
  }
  return ""
}

export type TipCommitInfo = { message: string; committerName: string | null }

/** 解析 `git show -s --pretty=format:%B%x1f%an%x1f%ae%x1f%cn%x1f%ce` 输出；空输出或字段不足返回 null。
 * 提交信息本身含 \x1f 属病态情况：仅取前 5 个字段；%cn 为空回退 %an。 */
export function parseGitShowOutput(out: string): TipCommitInfo | null {
  const parts = out.split("\x1f")
  if (parts.length < 5) return null
  const committer = parts[3].trim()
  const author = parts[1].trim()
  return {
    message: firstNonEmptyLine(parts[0]),
    committerName: committer || author || null,
  }
}

/** 推送消息「提交」行：`<提交者> - <信息首行>`，缺失部分省略，均无时为 "-" */
export function commitLine(committerName: string | null, message: string | null): string {
  return [committerName, message].filter(Boolean).join(" - ") || "-"
}
