import fs from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { writeReviewPromptFile } from "@/lib/ocr-config"

const dirs: string[] = []

afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { force: true, recursive: true })
})

function tmpHome() {
  fs.mkdirSync(".test_assets", { recursive: true })
  const dir = fs.mkdtempSync(path.resolve(".test_assets", "ocr-prompt-"))
  dirs.push(dir)
  return dir
}

describe("writeReviewPromptFile", () => {
  it("writes trimmed prompt into OCR_HOME and returns an absolute path", () => {
    const home = tmpHome()
    const file = writeReviewPromptFile(home, "  重点检查并发安全\n第二行  ")
    expect(file).toBe(path.resolve(home, "review-prompt.md"))
    expect(fs.readFileSync(file!, "utf8")).toBe("重点检查并发安全\n第二行")
  })

  it("returns null for empty/whitespace prompts without creating files", () => {
    const home = tmpHome()
    expect(writeReviewPromptFile(home, null)).toBeNull()
    expect(writeReviewPromptFile(home, "")).toBeNull()
    expect(writeReviewPromptFile(home, "   \n\t ")).toBeNull()
    expect(fs.existsSync(path.join(home, "review-prompt.md"))).toBe(false)
  })
})
