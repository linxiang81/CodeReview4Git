/**
 * OCR 失败诊断。
 *
 * 背景（实测，OCR v1.14.6）：站点原先从 OCR 的 stderr 里"猜"失败原因
 * （`classifyFailure` + `firstLine`），结果把 OCR 的**成功提示**
 * 「[ocr] Results written to ...」当成失败原因报给用户：
 *
 *     失败原因: 审核失败（退出码 1）: [ocr] Results written to /app/data/reviews/105.json
 *
 * 真因（网关 HTTP 404，全部文件评审失败）既不在首行，也常不在 stderr 里，
 * 而是写在报告 JSON 的 `retry_report` 里。
 *
 * OCR 报告 JSON 自带结构化失败信息（实测各失败形态）：
 *
 * | 失败形态               | 报告 JSON 位置                                              | 退出码 |
 * |------------------------|-------------------------------------------------------------|--------|
 * | provider HTTP 4xx/5xx  | retry_report.requests[].attempts[]: error_class + status_code | 1 |
 * | provider 连接失败       | attempts[].error_class="network", failure_phase="transport"   | 1 |
 * | provider 未配置         | **无报告 JSON**（stderr: resolve LLM endpoint: ...）           | 1 |
 * | 无效 commit ref        | **无报告 JSON**（stderr: not a valid commit ref）              | 1 |
 * | 工具轮次耗尽            | coverage.failed[].classification="budget"（无 retry_report）    | 1 |
 *
 * 所以：**报告 JSON 有信息 → 以 JSON 为准；没有 → 退回 stderr 文本**
 * （此时 stderr 里是 OCR 的启动期错误，信息完整）。
 *
 * `coverage.failed[].classification` 只有粗粒度类别
 * （provider / timeout / budget / configuration / panic / unknown），
 * 具体 HTTP 状态码要读 `retry_report`。
 */

export type OcrDiagnosis = {
  /** 面向用户的失败原因，直接写进 review_records.error_message。 */
  message: string
  /**
   * 是否属于「LLM 侧失效」（provider / 认证 / 限流 / 网络 / 配置）。
   *
   * 原来的判据是 `failure.startsWith("LLM")`——文案措辞一变就漏发告警。
   * #105 网关 404 持续 11 秒、全部文件评审失败，却因为文案不以 "LLM" 开头
   * 而没触发系统告警。这里改用结构化判据。
   */
  llmFailure: boolean
}

type Attempt = {
  error_class?: string
  failure_phase?: string
  status_code?: number
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null
}

/** 收集最终失败的请求中的失败尝试，兼容缺少 outcome 的旧报告。 */
function collectFailedAttempts(report: Record<string, unknown> | null): Attempt[] {
  const requests = report?.requests
  if (!Array.isArray(requests)) return []
  const out: Attempt[] = []
  for (const req of requests) {
    const request = asRecord(req)
    if (!request || (request.outcome !== undefined && request.outcome !== "failed")) continue
    if (!Array.isArray(request.attempts)) continue
    for (const a of request.attempts) {
      const rec = asRecord(a)
      if (rec && (rec.outcome === undefined || rec.outcome === "error")) out.push(rec as Attempt)
    }
  }
  return out
}

/** 读取诊断和部分失败摘要共用的覆盖统计。 */
export function readCoverageFailures(output: Record<string, unknown> | null) {
  const coverage = asRecord(asRecord(output?.manifest)?.coverage)
  const failed = Array.isArray(coverage?.failed) ? coverage.failed : []
  const kinds = new Set<string>()
  let llmRequestTimedOut = false
  for (const item of failed) {
    const failure = asRecord(item)
    const cls = asString(failure?.classification)
    if (cls) kinds.add(cls)
    // OCR v1.14.6 也将审核任务自身的 --timeout 归为 timeout，reason 用于区分两者。
    if (cls === "timeout" && asString(failure?.reason)?.startsWith("LLM request timed out;")) {
      llmRequestTimedOut = true
    }
  }
  return {
    failed: failed.length,
    selected: Array.isArray(coverage?.selected) ? coverage.selected.length : 0,
    classifications: [...kinds],
    llmRequestTimedOut,
  }
}

/** 「（7/7 个文件）」后缀，没有覆盖信息时为空串。 */
function scopeSuffix(failed: number, selected: number): string {
  return failed > 0 && selected > 0 ? `（${failed}/${selected} 个文件）` : ""
}

const HTTP_CLASS_LABEL: Record<number, string> = {
  400: "请求被拒绝（HTTP 400）",
  401: "认证失败（HTTP 401）",
  403: "权限不足（HTTP 403）",
  404: "接口不存在（HTTP 404）",
  408: "请求超时（HTTP 408）",
  413: "请求体过大（HTTP 413）",
  422: "请求参数不被接受（HTTP 422）",
  429: "触发限流（HTTP 429）",
  500: "服务端错误（HTTP 500）",
  502: "网关错误（HTTP 502）",
  503: "服务暂不可用（HTTP 503）",
  504: "网关超时（HTTP 504）",
}

/**
 * 从 OCR 报告 JSON 诊断失败原因。
 *
 * 返回 null 表示「报告 JSON 里没有可用信息」，调用方应退回 stderr 文本。
 */
export function diagnoseFromReport(output: Record<string, unknown> | null): OcrDiagnosis | null {
  if (!output) return null
  const attempts = collectFailedAttempts(asRecord(output.retry_report))
  const { classifications, failed, selected, llmRequestTimedOut } = readCoverageFailures(output)
  const scope = scopeSuffix(failed, selected)

  // 2xx 也可能在读取响应时失败，这类诊断依据 error_class。
  const codes = [...new Set(attempts.map((a) => a.status_code).filter(
    (code): code is number => typeof code === "number" && code > 0 && (code < 200 || code >= 300),
  ))]
  if (codes.length > 0) {
    const codeList = codes.join("/")

    // 状态码语义优先于 error_class：404 是「接口不存在」，
    // 而 error_class 只是笼统的 "provider"。
    const authCode = codes.find((code) => code === 401 || code === 403)
    if (authCode !== undefined) {
      return {
        message: `LLM 认证失败：${HTTP_CLASS_LABEL[authCode]}，请检查 LLM 配置的 API Key 与地址${scope}`,
        llmFailure: true,
      }
    }
    if (codes.includes(429)) {
      return {
        message: `LLM 限流/配额不足：${HTTP_CLASS_LABEL[429]}${scope}`,
        llmFailure: true,
      }
    }
    if (codes.includes(404)) {
      return {
        message: `LLM 接口不可用：${HTTP_CLASS_LABEL[404]}，请检查 LLM 配置的 Base URL（应含 /v1 前缀）${scope}`,
        llmFailure: true,
      }
    }
    const serverCode = codes.find((code) => code >= 500)
    if (serverCode !== undefined) {
      return {
        message: `LLM 服务端错误：${HTTP_CLASS_LABEL[serverCode] ?? `HTTP ${serverCode}`}${scope}`,
        llmFailure: true,
      }
    }
    const clientCode = codes.find((code) => code >= 400)
    if (clientCode !== undefined) {
      return {
        message: `LLM 请求被拒绝：${HTTP_CLASS_LABEL[clientCode] ?? `HTTP ${clientCode}`}${scope}`,
        llmFailure: true,
      }
    }
    return {
      message: `LLM 请求失败：HTTP ${codeList}${scope}`,
      llmFailure: true,
    }
  }

  // 传输层失败：连不上、DNS 失败、TLS 失败。
  const transport = attempts.find(
    (a) => a.failure_phase === "transport" || a.error_class === "network",
  )
  if (transport) {
    return {
      message: `LLM 连接失败（${asString(transport.error_class) ?? "network"}）：请检查 LLM 地址与网络连通性${scope}`,
      llmFailure: true,
    }
  }

  // 认证类：某些 provider 用 200 + error body 表达认证失败。
  const auth = attempts.find(
    (a) => a.error_class === "authentication" || a.error_class === "authorization",
  )
  if (auth) {
    return {
      message: `LLM 认证失败（${auth.error_class}）：请检查 LLM 配置的 API Key${scope}`,
      llmFailure: true,
    }
  }

  const rateLimited = attempts.find((a) => a.error_class === "rate_limited")
  if (rateLimited) {
    return {
      message: `LLM 限流/配额不足（rate_limited）${scope}`,
      llmFailure: true,
    }
  }

  if (llmRequestTimedOut || attempts.some((a) => a.error_class === "timeout")) {
    return {
      message: `LLM 请求超时（timeout）${scope}`,
      llmFailure: true,
    }
  }

  // 多个文件可能因不同原因失败，优先诊断需要系统告警的 LLM 故障。
  if (classifications.includes("configuration")) {
    return {
      message: `审核未完成：LLM 配置问题（configuration）${scope}`,
      llmFailure: true,
    }
  }

  if (classifications.includes("provider")) {
    return {
      message: `LLM 供应商请求失败（provider）${scope}`,
      llmFailure: true,
    }
  }

  if (classifications.includes("budget")) {
    return {
      message: `审核未完成：工具调用轮次用尽（budget）${scope}`,
      llmFailure: false,
    }
  }

  if (classifications.includes("panic")) {
    return {
      message: `审核异常终止：OCR 内部错误（panic）${scope}`,
      llmFailure: false,
    }
  }

  if (classifications.includes("timeout")) {
    return {
      message: `审核超时：部分文件未能在时限内完成（timeout）${scope}`,
      llmFailure: false,
    }
  }

  // 有分类但都不认识
  if (classifications.length > 0) {
    return {
      message: `审核失败（${classifications.join(", ")}）${scope}`,
      llmFailure: false,
    }
  }

  const reportMessage = asString(output.message)?.trim()
  const terminal = asRecord(output.manifest)?.terminal_state
  if (reportMessage && (output.status === "failed" || terminal === "failed")) {
    return { message: reportMessage.slice(0, 300), llmFailure: false }
  }

  return null
}

/**
 * 从 OCR 的 stderr/stdout 里提取失败原因（报告 JSON 缺失时的兜底）。
 *
 * 与旧实现的关键差别：**取 OCR 的 Error: 行 / 最后一行非空行**，
 * 而不是第一行。OCR 把「[ocr] Results written to ...」打在第一行
 * （那是成功提示），真因（Error: ...）在最后一行。旧实现取第一行 →
 * 把成功提示当失败原因报出来。
 *
 * 同时**只在这几行文本上做分类匹配**，不再对整段 combined
 * （含报告 JSON 里的 sha256 十六进制）做匹配——旧实现因此会在
 * 哈希里偶然出现 "429" 时误报「LLM 限流/配额不足」。
 */
export function diagnoseFromOutputText(text: string, exitCode: number | null): OcrDiagnosis {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((line) => line && !line.startsWith("[ocr] Results written to "))
  // OCR 的致命错误行以 "Error:" 开头；没有则取最后一行非空行。
  const errorLine = lines.find((l) => /^Error:/.test(l))
  const picked = errorLine ?? lines[lines.length - 1] ?? "无输出"
  const detail = picked.slice(0, 300)
  const lower = detail.toLowerCase()

  // LLM 侧失效的判据：出现 LLM 相关词，或带上下文的 HTTP 状态码。
  // 不能用裸数字（报告 JSON 的 sha256 里可能偶然出现 "429"）。
  const llmFailure =
    /(llm|api key|apikey|provider|model|endpoint|rate.?limit|quota|unauthorized|forbidden|authentication)/.test(lower) ||
    /http[^\n]*\b(401|403|404|429|500|502|503|504)\b/.test(lower)

  // 保留原有的细分分类（针对启动期错误：provider 未配置 / 无效 ref 等）
  if (/(resolve llm endpoint|no api_key|not configured in custom_providers)/.test(lower)) {
    return { message: `LLM 配置无效：${detail}`, llmFailure: true }
  }
  if (/(not a valid commit ref|cannot find merge-base)/.test(lower)) {
    return { message: `审核范围无效：${detail}`, llmFailure: false }
  }
  // 以下匹配都要求「有上下文的特征」，不能是裸数字：
  // 报告 JSON 里的 sha256 十六进制可能偶然包含 "429" / "401"，
  // 旧实现对整段文本匹配 → 误报「限流」「认证失败」。
  if (/(http[^\n]*\b(401|403)\b|\b(unauthorized|forbidden|invalid api key|incorrect api key|authentication)\b)/.test(lower)) {
    return { message: `LLM 认证失败（退出码 ${exitCode}），请检查 LLM 配置`, llmFailure: true }
  }
  if (/(rate.?limit|quota|\bhttp[^\n]*\b429\b)/.test(lower)) {
    return { message: `LLM 限流/配额不足（退出码 ${exitCode}）`, llmFailure: true }
  }
  if (/(econnrefused|enotfound|etimedout|connection (refused|reset|error)|fetch failed|getaddrinfo|no such host|network is unreachable)/.test(lower)) {
    return { message: `LLM 连接失败（退出码 ${exitCode}），请检查 LLM 地址与网络`, llmFailure: true }
  }
  if (/(max.?tokens|token limit|context length)/.test(lower)) {
    return { message: `超出 LLM token 上限（退出码 ${exitCode}）`, llmFailure: false }
  }
  if (/(not a git repository|fatal:)/.test(lower)) {
    return { message: `git/仓库错误（退出码 ${exitCode}）: ${detail}`, llmFailure: false }
  }
  return { message: `审核失败（退出码 ${exitCode}）: ${detail}`, llmFailure }
}
