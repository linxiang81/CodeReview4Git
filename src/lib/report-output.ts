import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { getReviewsDir } from "@/lib/data-dir"

/**
 * 读取 OCR 报告 JSON（/reviews/commit/{sha} 与 /api/reviews/[id] 共用；此前两处逐字重复）。
 *
 * - 异步读取：同步 readFileSync + JSON.parse 会阻塞单进程服务的事件循环；
 * - 路径归属：reportPath 只允许落在 getReviewsDir() 下（worker 按 recordId.json 写入），
 *   目录外的路径直接拒绝，避免库里被写入异常路径时读到任意文件；
 * - 大小上限：正常报告远小于此，超限视为不可用（防异常大文件在轮询下反复放大阻塞）；
 * - 对象校验：合法 JSON 的字符串/数字/数组不是报告对象，按不可用处理，避免上层误判「报告可用」；
 * - 失败日志：缺失/权限/损坏/超限/非对象均留日志（前缀 [report]），上层统一得到 null。
 *
 * 返回非 null 对象当且仅当文件存在、大小未超限且 JSON 解析为对象。
 */
export const MAX_REPORT_BYTES = 16 * 1024 * 1024

export async function readReportOutput(
  reportPath: string | null,
): Promise<Record<string, unknown> | null> {
  if (!reportPath) return null
  const resolved = path.resolve(reportPath)
  const reviewsDir = path.resolve(getReviewsDir())
  if (resolved !== reviewsDir && !resolved.startsWith(reviewsDir + path.sep)) {
    console.error(`[report] 拒绝读取报告目录之外的路径: ${resolved}`)
    return null
  }
  let info
  try {
    info = await stat(resolved)
  } catch (e) {
    console.error(`[report] 读取报告失败: ${resolved}: ${(e as Error).message}`)
    return null
  }
  if (!info.isFile()) {
    console.error(`[report] 报告路径不是文件: ${resolved}`)
    return null
  }
  if (info.size > MAX_REPORT_BYTES) {
    console.error(`[report] 报告超过大小上限 (${info.size} > ${MAX_REPORT_BYTES} 字节): ${resolved}`)
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(resolved, "utf8"))
  } catch (e) {
    console.error(`[report] 报告解析失败: ${resolved}: ${(e as Error).message}`)
    return null
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    console.error(`[report] 报告 JSON 不是对象: ${resolved}`)
    return null
  }
  return parsed as Record<string, unknown>
}