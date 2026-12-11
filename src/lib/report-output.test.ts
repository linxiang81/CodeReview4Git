import fs from "node:fs"
import path from "node:path"
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import { getReviewsDir } from "@/lib/data-dir"
import { MAX_REPORT_BYTES, readReportOutput } from "./report-output"

// 用进程专属的 .test_assets 子目录作 DATA_DIR：getDataDir() 每次调用都读环境变量，
// 因此改 env 即可把报告根目录切到临时目录，不碰真实 data/。
const baseDir = path.join(process.cwd(), ".test_assets", `report-output-test-${process.pid}`)
const prevDataDir = process.env.DATA_DIR
process.env.DATA_DIR = baseDir
const reviewsDir = getReviewsDir()

function writeReport(name: string, content: string): string {
  const p = path.join(reviewsDir, name)
  fs.writeFileSync(p, content)
  return p
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {})
})

afterAll(() => {
  vi.restoreAllMocks()
  if (prevDataDir === undefined) delete process.env.DATA_DIR
  else process.env.DATA_DIR = prevDataDir
  fs.rmSync(baseDir, { recursive: true, force: true })
})

describe("readReportOutput", () => {
  it("returns null for null/missing paths and logs the failure", async () => {
    expect(await readReportOutput(null)).toBeNull()
    expect(await readReportOutput(path.join(reviewsDir, "missing.json"))).toBeNull()
    expect(console.error).toHaveBeenCalled()
  })

  it("returns the parsed object for a valid report", async () => {
    const p = writeReport("ok.json", JSON.stringify({ status: "complete", comments: [] }))
    await expect(readReportOutput(p)).resolves.toEqual({ status: "complete", comments: [] })
  })

  it("returns null for non-object JSON, invalid JSON, and oversize files", async () => {
    for (const [name, content] of [
      ["num.json", "123"],
      ["str.json", "\"x\""],
      ["arr.json", "[1,2]"],
      ["bad.json", "{not json"],
    ] as const) {
      expect(await readReportOutput(writeReport(name, content)), name).toBeNull()
    }
    const big = path.join(reviewsDir, "big.json")
    fs.writeFileSync(big, "")
    fs.truncateSync(big, MAX_REPORT_BYTES + 1)
    expect(await readReportOutput(big)).toBeNull()
  })

  it("rejects paths outside the reviews dir even when the JSON is valid", async () => {
    const outside = path.join(baseDir, "outside.json")
    fs.writeFileSync(outside, JSON.stringify({ status: "complete" }))
    expect(await readReportOutput(outside)).toBeNull()
    expect(console.error).toHaveBeenCalled()
  })
})