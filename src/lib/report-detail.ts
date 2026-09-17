import { aggregateComments, type Counts } from "./ocr-stats"

export type ReportComment = {
  path: string
  content: string
  suggestionCode: string | null
  existingCode: string | null
  startLine: number | null
  endLine: number | null
  category: string | null
  severity: string | null
}

export type ReportCommentGroup = {
  path: string
  comments: ReportComment[]
}

export type ReportCoverage = {
  selected: number
  completed: number
  reused: number
  failed: number
  waived: number
  paths: string[]
}

export type ReportDetail = {
  meta: {
    status: string | null
    model: string | null
    message: string | null
    sessionId: string | null
    ocrVersion: string | null
  }
  summary: {
    filesReviewed: number | null
    comments: number | null
    toolCallsTotal: number | null
    elapsedMs: number | null
  }
  tokens: {
    total: number | null
    input: number | null
    output: number | null
    cacheRead: number | null
    elapsed: string | null
  }
  coverage: ReportCoverage | null
  comments: ReportComment[]
  groups: ReportCommentGroup[]
  severityCounts: Counts | null
  categoryCounts: Counts | null
  files: string[]
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function asString(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null
}

function asNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

function parseComment(v: unknown): ReportComment | null {
  const rec = asRecord(v)
  if (!rec) return null
  const path = asString(rec.path)
  const content = asString(rec.content)
  if (!path || !content) return null
  const end = asNumber(rec.end_line)
  const start = asNumber(rec.start_line)
  return {
    path,
    content,
    suggestionCode: asString(rec.suggestion_code),
    existingCode: asString(rec.existing_code),
    startLine: start ?? end,
    endLine: end ?? start,
    category: asString(rec.category),
    severity: asString(rec.severity),
  }
}

function parseCoverage(manifest: Record<string, unknown> | null): ReportCoverage | null {
  const coverage = manifest ? asRecord(manifest.coverage) : null
  if (!coverage) return null
  const paths = asArray(coverage.selected)
    .map((s) => asRecord(s)?.path)
    .filter((p): p is string => typeof p === "string" && !!p.trim())
  return {
    selected: asArray(coverage.selected).length,
    completed: asArray(coverage.completed).length,
    reused: asArray(coverage.reused).length,
    failed: asArray(coverage.failed).length,
    waived: asArray(coverage.waived).length,
    paths,
  }
}

/** 防御性解析报告 JSON（缺字段容忍）；非对象输入返回 null */
export function parseReportDetail(raw: unknown): ReportDetail | null {
  const root = asRecord(raw)
  if (!root) return null

  const comments = asArray(root.comments)
    .map(parseComment)
    .filter((c): c is ReportComment => c !== null)

  const grouped = new Map<string, ReportComment[]>()
  for (const c of comments) {
    const list = grouped.get(c.path)
    if (list) list.push(c)
    else grouped.set(c.path, [c])
  }
  const groups: ReportCommentGroup[] = [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, list]) => ({
      path,
      comments: [...list].sort(
        (a, b) => (a.startLine ?? Number.MAX_SAFE_INTEGER) - (b.startLine ?? Number.MAX_SAFE_INTEGER),
      ),
    }))

  const llm = asRecord(root.llm)
  const manifest = asRecord(root.manifest)
  const execution = manifest ? asRecord(manifest.execution) : null
  const coverage = parseCoverage(manifest)
  const files =
    coverage && coverage.paths.length > 0
      ? coverage.paths
      : [...new Set(comments.map((c) => c.path))].sort((a, b) => a.localeCompare(b))

  const severityCounts = comments.length > 0 ? aggregateComments(comments).severity : null
  const categoryCounts = comments.length > 0 ? aggregateComments(comments).category : null

  const summary = asRecord(root.summary)
  const tokens = {
    total: asNumber(summary?.total_tokens),
    input: asNumber(summary?.input_tokens),
    output: asNumber(summary?.output_tokens),
    cacheRead: asNumber(summary?.cache_read_tokens),
    elapsed: asString(summary?.elapsed),
  }

  return {
    meta: {
      status: asString(root.status),
      model: asString(llm?.model),
      message: asString(root.message),
      sessionId: asString(root.session_id),
      ocrVersion: asString(execution?.ocr_version),
    },
    summary: {
      filesReviewed: asNumber(summary?.files_reviewed),
      comments: asNumber(summary?.comments),
      toolCallsTotal: asNumber(asRecord(root.tool_calls)?.total),
      elapsedMs: asNumber(manifest?.elapsed_ms),
    },
    tokens,
    coverage,
    comments,
    groups,
    severityCounts: severityCounts && Object.keys(severityCounts).length > 0 ? severityCounts : null,
    categoryCounts:
      categoryCounts && Object.keys(categoryCounts).length > 0 ? categoryCounts : null,
    files,
  }
}
