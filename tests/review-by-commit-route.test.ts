import fs from "node:fs"
import path from "node:path"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { afterAll, expect, it, vi } from "vitest"
import { getDb } from "@/db"
import * as schema from "@/db/schema"
import { getReviewsDir } from "@/lib/data-dir"
import { GET } from "@/app/reviews/commit/[commitId]/route"

vi.mock("@/db", () => ({ getDb: vi.fn() }))

// 本地址可匿名查看：跳过会话门禁（requireReviewViewAccess），其余逻辑（按 SHA 查记录）用真实实现
vi.mock("@/lib/review-detail-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/review-detail-access")>()
  return { ...actual, requireReviewViewAccess: vi.fn(async () => null) }
})

const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})

// 报告文件根目录切到 .test_assets 子目录（getDataDir 每次调用都读 DATA_DIR 环境变量），不碰真实 data/
const dataDir = path.join(process.cwd(), ".test_assets", `review-by-commit-route-${process.pid}`)
const prevDataDir = process.env.DATA_DIR
process.env.DATA_DIR = dataDir
const reviewsDir = getReviewsDir()

afterAll(() => {
  if (prevDataDir === undefined) delete process.env.DATA_DIR
  else process.env.DATA_DIR = prevDataDir
  fs.rmSync(dataDir, { recursive: true, force: true })
})

function makeDb() {
  const sqlite = new Database(":memory:")
  const db = drizzle(sqlite, { schema })
  migrate(db, { migrationsFolder: "./drizzle" })
  vi.mocked(getDb).mockReturnValue(db)
  const createdAt = new Date().toISOString()
  const project = db.insert(schema.projects).values({
    name: "Example", slug: "example", gitUrl: "https://example.invalid/project.git", createdAt,
  }).returning().get()
  return { sqlite, db, project, createdAt, sha: "a".repeat(40) }
}

function insertReview(
  db: ReturnType<typeof makeDb>["db"], projectId: number, createdAt: string, sha: string,
  overrides: Partial<typeof schema.reviewRecords.$inferInsert> = {},
) {
  return db.insert(schema.reviewRecords).values({
    projectId, createdAt, triggerType: "push", toRef: sha, status: "success", ...overrides,
  }).returning().get()
}

function callGet(commitId: string) {
  return GET(
    new Request(`http://localhost/reviews/commit/${commitId}`),
    { params: Promise.resolve({ commitId }) },
  )
}

/**
 * /reviews/commit/{sha} 是可匿名读取的 JSON 出口，record 不得外泄作者姓名/邮箱类字段
 * （mainAuthorName / mainAuthorEmail / authorsJson / latestCommitterName，及误写的 authorJson），
 * 也不得外泄服务器本地路径 reportPath 与内部 llmConfigId；其余字段（如 status、latestCommitMessage）保留。
 */
it("strips author name/email fields (and internal fields) from record", async () => {
  const { sqlite, db, project, createdAt, sha } = makeDb()
  try {
    insertReview(db, project.id, createdAt, sha, {
      mainAuthorName: "Alice SecretName",
      mainAuthorEmail: "alice-secret@example.com",
      authorsJson: JSON.stringify([
        { name: "Alice SecretName", email: "alice-secret@example.com" },
        { name: "Bob SecretName", email: "bob-secret@example.com" },
      ]),
      latestCommitterName: "Carol SecretName",
      latestCommitMessage: "fix: something",
      reportPath: "/srv/private/report.json",
    })

    const res = await callGet(sha)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { record: Record<string, unknown> }
    for (const key of [
      "mainAuthorName", "mainAuthorEmail", "authorsJson", "authorJson",
      "latestCommitterName", "reportPath", "llmConfigId",
    ]) {
      expect(body.record).not.toHaveProperty(key)
    }
    expect(body.record).toMatchObject({ status: "success", latestCommitMessage: "fix: something" })
    const serialized = JSON.stringify(body)
    expect(serialized).not.toContain("Alice SecretName")
    expect(serialized).not.toContain("alice-secret@example.com")
    expect(serialized).not.toContain("bob-secret@example.com")
    expect(serialized).not.toContain("Carol SecretName")
    expect(serialized).not.toContain("/srv/private/report.json")
  } finally {
    sqlite.close()
  }
})

it("returns 404 invalid_commit_id for a malformed SHA, with no-cache", async () => {
  const res = await callGet("not-a-sha")
  expect(res.status).toBe(404)
  expect(res.headers.get("cache-control")).toContain("no-store")
  const body = (await res.json()) as { message: string }
  expect(body.message).toBe("invalid_commit_id")
})

it("hides reviews created more than 7 days ago from anonymous readers", async () => {
  const { sqlite, db, project, sha } = makeDb()
  try {
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString()
    insertReview(db, project.id, old, sha, { mainAuthorName: "Old Author" })
    const res = await callGet(sha)
    expect(res.status).toBe(404)
    const body = (await res.json()) as { message: string }
    expect(body.message).toBe("not_found")
    expect(JSON.stringify(body)).not.toContain("Old Author")
  } finally {
    sqlite.close()
  }
})

it("returns 404 not_found with Retry-After for an unknown SHA", async () => {
  const { sqlite } = makeDb()
  try {
    const res = await callGet("b".repeat(40))
    expect(res.status).toBe(404)
    expect(res.headers.get("retry-after")).toBe("120")
    expect(res.headers.get("cache-control")).toContain("no-store")
    const body = (await res.json()) as { message: string }
    expect(body.message).toBe("not_found")
  } finally {
    sqlite.close()
  }
})

it("returns partial record as a terminal usable result without Retry-After", async () => {
  const { sqlite, db, project, createdAt, sha } = makeDb()
  try {
    const reportPath = path.join(reviewsDir, "report-partial.json")
    fs.writeFileSync(reportPath, JSON.stringify({ status: "partial", comments: [{ content: "finding" }] }))
    insertReview(db, project.id, createdAt, sha, {
      status: "partial",
      errorMessage: "部分文件审核失败：2/17（provider）",
      reportPath,
    })
    const res = await callGet(sha)
    expect(res.status).toBe(200)
    expect(res.headers.get("retry-after")).toBeNull()
    const body = (await res.json()) as {
      record: Record<string, unknown>
      output: Record<string, unknown> | null
      message: string | null
    }
    expect(body.record).toMatchObject({ status: "partial" })
    expect(body.message).toBeNull()
    expect(body.output?.status).toBe("partial")
  } finally {
    sqlite.close()
  }
})

it("returns pending with Retry-After for a queued record", async () => {
  const { sqlite, db, project, createdAt, sha } = makeDb()
  try {
    insertReview(db, project.id, createdAt, sha, { status: "queued" })
    const res = await callGet(sha)
    expect(res.status).toBe(200)
    expect(res.headers.get("retry-after")).toBe("120")
    const body = (await res.json()) as { message: string; output: unknown }
    expect(body.message).toBe("pending")
    expect(body.output).toBeNull()
  } finally {
    sqlite.close()
  }
})

it("strips diagnostic output fields including manifest, and masks site-llm-<id> in retained text", async () => {
  const { sqlite, db, project, createdAt, sha } = makeDb()
  try {
    const reportPath = path.join(reviewsDir, "report-success.json")
    const manifest = {
      execution: { provider: "site-llm-7", model: "group/code-review" },
      coverage: {
        selected: [{ item_id: "aaa111", path: "src/a.ts", fingerprint: "bbb222" }],
        completed: [{ item_id: "aaa111", path: "src/a.ts", fingerprint: "bbb222" }],
        failed: [{ item_id: "ccc333", path: "src/b.ts", fingerprint: "ddd444", classification: "timeout", reason: "LLM request timed out" }],
        excluded: [{ item_id: "eee555", path: "README.md", exclude_reason: "unsupported_ext" }],
      },
    }
    fs.writeFileSync(reportPath, JSON.stringify({
      status: "complete",
      message: "Review complete",
      llm: { provider: "site-llm-7", model: "group/code-review" },
      summary: { files_reviewed: 1, comments: 1, total_tokens: 12345 },
      tool_calls: { total: 3 },
      groups: [{ label: "small change set", files: ["src/a.ts"] }],
      manifest,
      comments: [{ content: "provider site-llm-7 failed" }],
      retry_report: { requests: [{ provider: "site-llm-7", attempts: [{ status_code: 404 }] }] },
    }))
    insertReview(db, project.id, createdAt, sha, {
      reportPath,
      errorMessage: 'provider "site-llm-7" is not configured',
    })

    const res = await callGet(sha)
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      record: Record<string, unknown>
      output: {
        status: string
        comments: { content: string }[]
      } | null
      message: string | null
    }
    expect(body.message).toBeNull()
    for (const key of [
      "llm", "summary", "tool_calls", "groups", "session_id", "retry_report", "manifest",
    ]) {
      expect(body.output).not.toHaveProperty(key)
    }
    expect(body.output).not.toHaveProperty("coverage")
    // manifest 里的 provider 名与 coverage 明细都不再外泄
    expect(JSON.stringify(body)).not.toContain("aaa111")
    expect(JSON.stringify(body)).not.toContain("fingerprint")
    expect(JSON.stringify(body)).not.toContain("unsupported_ext")
    expect(body.output?.status).toBe("complete")
    expect(body.output?.comments).toEqual([{ content: "provider site-llm failed" }])
    expect(body.output?.comments[0]?.content).toBe("provider site-llm failed")
    expect(body.record.errorMessage).toBe('provider "site-llm" is not configured')
    expect(JSON.stringify(body)).not.toContain("site-llm-7")
    expect(JSON.stringify(body)).not.toContain("files_reviewed")
  } finally {
    sqlite.close()
  }
})

it("keeps status and comments when the report has no manifest", async () => {
  const { sqlite, db, project, createdAt, sha } = makeDb()
  try {
    const reportPath = path.join(reviewsDir, "report-no-manifest.json")
    fs.writeFileSync(reportPath, JSON.stringify({
      status: "complete",
      session_id: "sess-2",
      retry_report: { requests: [] },
      comments: [{ content: "finding" }],
    }))
    insertReview(db, project.id, createdAt, sha, { reportPath })
    const res = await callGet(sha)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { output: Record<string, unknown> | null; message: string | null }
    expect(body.message).toBeNull()
    expect(body.output).not.toHaveProperty("coverage")
    expect(body.output).not.toHaveProperty("manifest")
    expect(body.output).not.toHaveProperty("session_id")
    expect(body.output).not.toHaveProperty("retry_report")
    expect(body.output?.comments).toEqual([{ content: "finding" }])
  } finally {
    sqlite.close()
  }
})

it("returns report_unavailable when the report file contains non-object JSON", async () => {
  const { sqlite, db, project, createdAt, sha } = makeDb()
  try {
    const reportPath = path.join(reviewsDir, "report-nonobject.json")
    fs.writeFileSync(reportPath, "123")
    insertReview(db, project.id, createdAt, sha, { reportPath })

    const res = await callGet(sha)
    expect(res.status).toBe(200)
    const body = (await res.json()) as { message: string; output: unknown }
    expect(body.message).toBe("report_unavailable")
    expect(body.output).toBeNull()
  } finally {
    sqlite.close()
  }
})

it("returns a JSON 500 with Retry-After (not an HTML error page) when the DB throws", async () => {
  const { sqlite, db } = makeDb()
  consoleError.mockClear()
  vi.mocked(getDb).mockImplementation(() => { throw new Error("SQLITE_BUSY") })
  try {
    const res = await callGet("c".repeat(40))
    expect(res.status).toBe(500)
    expect(res.headers.get("content-type")).toContain("application/json")
    expect(res.headers.get("retry-after")).toBe("120")
    expect(res.headers.get("cache-control")).toContain("no-store")
    const body = (await res.json()) as { message: string }
    expect(body.message).toBe("internal_error")
    expect(consoleError).toHaveBeenCalled()
  } finally {
    vi.mocked(getDb).mockReturnValue(db)
    sqlite.close()
  }
})