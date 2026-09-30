/** 代码行数（末尾换行不额外计行，与 shiki 渲染的行数一致） */
export function countLines(code: string): number {
  return code.split("\n").length
}

/**
 * 「现有代码」的真实起始行号：仅当代码行数与 start_line–end_line 区间长度吻合时返回 startLine。
 * LLM 输出不可信，行数与区间不符时宁可不显示行号，也不显示错误行号。
 * endLine 缺失时按 startLine 处理（单行区间）。
 */
export function existingLineStart(
  existingCode: string | null,
  startLine: number | null,
  endLine: number | null,
): number | null {
  if (!existingCode) return null
  if (startLine == null) return null
  const end = endLine ?? startLine
  return countLines(existingCode) === end - startLine + 1 ? startLine : null
}
