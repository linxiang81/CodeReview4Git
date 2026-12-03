import { describe, it, expect } from "vitest"
import { diagnoseFromReport, diagnoseFromOutputText } from "./ocr-diagnose"

/**
 * OCR 失败诊断。
 *
 * 背景（实测）：#105 报「审核失败（退出码 1）: [ocr] Results written to
 * /app/data/reviews/105.json」——把 OCR 的**成功提示**当成了失败原因。
 * 真因（网关 HTTP 404）在报告 JSON 的 retry_report 里。
 *
 * 本组用例基于**实测**的各失败形态的 OCR 报告 JSON（OCR v1.14.6，
 * 用 mock LLM 服务分别造出 401/404/429/500/连接失败/工具轮次耗尽）。
 */

describe("diagnoseFromReport", () => {
  it("returns null when there is no report", () => {
    expect(diagnoseFromReport(null)).toBeNull()
  })

  it("returns null when the report carries no failure information", () => {
    expect(diagnoseFromReport({})).toBeNull()
    expect(diagnoseFromReport({ manifest: {} })).toBeNull()
    expect(diagnoseFromReport({ manifest: { coverage: { failed: [] } } })).toBeNull()
  })

  it("diagnoses HTTP 404 as an unreachable endpoint (the #105 case)", () => {
    // 实测形态：网关 404，7/7 文件评审失败
    const report = {
      status: "failed",
      message: "Review failed: 0 finding(s); 7 of 7 selected item(s) failed.",
      manifest: {
        terminal_state: "failed",
        coverage: {
          selected: [{ path: "a.ts" }, { path: "b.ts" }],
          completed: [],
          failed: [
            { path: "a.ts", classification: "provider", reason: "provider or subtask request failed" },
            { path: "b.ts", classification: "provider", reason: "provider or subtask request failed" },
          ],
        },
      },
      retry_report: {
        total_requests: 8,
        failed_requests: 8,
        requests: [
          {
            logical_request_id: "03aeb402",
            provider: "magpie",
            model: "group/free",
            file_path: "src/lib/code-block.ts",
            task_type: "main_task",
            request_no: 1,
            outcome: "failed",
            attempts: [
              {
                attempt: 1,
                outcome: "error",
                error_class: "provider",
                failure_phase: "http",
                status_code: 404,
                duration_to_headers_ms: 485,
              },
            ],
          },
        ],
      },
    }
    const d = diagnoseFromReport(report)
    expect(d).not.toBeNull()
    // 必须说清是「接口不存在」，而不是笼统的 provider
    expect(d!.message).toContain("404")
    expect(d!.message).toContain("Base URL")
    expect(d!.message).toContain("2/2")
    // 网关不可用属于 LLM 侧失效 → 应触发告警
    expect(d!.llmFailure).toBe(true)
    // 绝不能把 OCR 的成功提示当失败原因
    expect(d!.message).not.toContain("Results written to")
  })

  it("diagnoses HTTP 401 as an authentication failure", () => {
    const report = {
      manifest: {
        coverage: { selected: [{ path: "a.ts" }], failed: [{ path: "a.ts", classification: "provider" }] },
      },
      retry_report: {
        requests: [
          {
            attempts: [
              { attempt: 1, outcome: "error", error_class: "authentication", failure_phase: "http", status_code: 401 },
            ],
          },
        ],
      },
    }
    const d = diagnoseFromReport(report)!
    expect(d.message).toContain("认证失败")
    expect(d.message).toContain("401")
    expect(d.llmFailure).toBe(true)
  })

  it("diagnoses HTTP 403 as an authorization failure", () => {
    const report = {
      manifest: { coverage: { selected: [{ path: "a.ts" }], failed: [{ path: "a.ts", classification: "provider" }] } },
      retry_report: {
        requests: [{ attempts: [{ attempt: 1, outcome: "error", error_class: "provider", failure_phase: "http", status_code: 403 }] }],
      },
    }
    const d = diagnoseFromReport(report)!
    expect(d.message).toContain("权限不足")
    expect(d.llmFailure).toBe(true)
  })

  it("diagnoses HTTP 429 as rate limiting", () => {
    const report = {
      manifest: { coverage: { selected: [{ path: "a.ts" }], failed: [{ path: "a.ts", classification: "provider" }] } },
      retry_report: {
        requests: [{ attempts: [{ attempt: 1, outcome: "error", error_class: "rate_limited", failure_phase: "http", status_code: 429 }] }],
      },
    }
    const d = diagnoseFromReport(report)!
    expect(d.message).toContain("限流")
    expect(d.llmFailure).toBe(true)
  })

  it("diagnoses HTTP 500 as a server error", () => {
    const report = {
      manifest: { coverage: { selected: [{ path: "a.ts" }], failed: [{ path: "a.ts", classification: "provider" }] } },
      retry_report: {
        requests: [{ attempts: [{ attempt: 1, outcome: "error", error_class: "provider", failure_phase: "http", status_code: 500 }] }],
      },
    }
    const d = diagnoseFromReport(report)!
    expect(d.message).toContain("服务端错误")
    expect(d.llmFailure).toBe(true)
  })

  it("diagnoses a transport failure as a connection problem", () => {
    const report = {
      manifest: { coverage: { selected: [{ path: "a.ts" }], failed: [{ path: "a.ts", classification: "provider" }] } },
      retry_report: {
        requests: [{ attempts: [{ attempt: 1, outcome: "error", error_class: "network", failure_phase: "transport" }] }],
      },
    }
    const d = diagnoseFromReport(report)!
    expect(d.message).toContain("连接失败")
    expect(d.llmFailure).toBe(true)
  })

  it("diagnoses budget exhaustion as NOT an LLM failure", () => {
    // 实测形态：LLM 正常响应，但工具轮次用尽 → 无 retry_report，
    // 只有 coverage.failed[].classification = "budget"
    const report = {
      status: "failed",
      manifest: {
        terminal_state: "failed",
        coverage: {
          selected: [{ path: "a.ts" }, { path: "b.ts" }],
          completed: [],
          failed: [
            { path: "a.ts", classification: "budget", reason: "reached the maximum tool-request rounds without finishing" },
            { path: "b.ts", classification: "budget", reason: "reached the maximum tool-request rounds without finishing" },
          ],
        },
      },
    }
    const d = diagnoseFromReport(report)!
    expect(d.message).toContain("工具调用轮次用尽")
    expect(d.message).toContain("budget")
    // LLM 正常响应 → 不应误报 LLM 失效告警
    expect(d.llmFailure).toBe(false)
  })

  it("diagnoses a provider classification without a retry report", () => {
    const report = {
      manifest: {
        coverage: {
          selected: [{ path: "a.ts" }],
          failed: [{ path: "a.ts", classification: "provider" }],
        },
      },
    }
    const d = diagnoseFromReport(report)!
    expect(d.message).toContain("provider")
    expect(d.llmFailure).toBe(true)
  })

  it("does not report a file count when coverage is absent", () => {
    const report = {
      retry_report: {
        requests: [{ attempts: [{ attempt: 1, outcome: "error", error_class: "provider", failure_phase: "http", status_code: 404 }] }],
      },
    }
    const d = diagnoseFromReport(report)!
    expect(d.message).toContain("404")
    expect(d.message).not.toMatch(/\d+\/\d+ 个文件/)
  })

  it("collects multiple distinct status codes", () => {
    const report = {
      retry_report: {
        requests: [
          { attempts: [{ attempt: 1, outcome: "error", error_class: "provider", failure_phase: "http", status_code: 404 }] },
          { attempts: [{ attempt: 1, outcome: "error", error_class: "provider", failure_phase: "http", status_code: 500 }] },
        ],
      },
    }
    const d = diagnoseFromReport(report)!
    // 404 优先（更具体），不能只说 500
    expect(d.message).toContain("404")
  })

  it("ignores recovered requests and successful attempts when diagnosing an HTTP failure", () => {
    const report = {
      retry_report: {
        requests: [
          {
            outcome: "recovered",
            attempts: [{ outcome: "error", status_code: 429 }, { outcome: "success", status_code: 200 }],
          },
          { attempts: [{ outcome: "success", status_code: 200 }, { status_code: 404 }] },
        ],
      },
    }
    expect(diagnoseFromReport(report)).toMatchObject({ message: expect.stringContaining("404"), llmFailure: true })
  })

  it("uses the authentication status even when another request failed first", () => {
    const report = {
      retry_report: { requests: [{ attempts: [{ status_code: 404 }] }, { attempts: [{ status_code: 401 }] }] },
    }
    expect(diagnoseFromReport(report)).toMatchObject({ message: expect.stringContaining("HTTP 401"), llmFailure: true })
  })

  it.each(["provider", "configuration"])("prioritizes %s over budget exhaustion", (classification) => {
    const report = { manifest: { coverage: { failed: [{ classification: "budget" }, { classification }] } } }
    expect(diagnoseFromReport(report)).toMatchObject({ message: expect.stringContaining(classification), llmFailure: true })
  })

  it("alerts on LLM request timeouts reported by either attempts or coverage", () => {
    const fromAttempt = {
      retry_report: {
        requests: [{ outcome: "failed", attempts: [{ outcome: "error", status_code: 200, error_class: "timeout" }] }],
      },
    }
    const fromCoverage = {
      manifest: {
        coverage: { failed: [{
          classification: "timeout",
          reason: "LLM request timed out; configure OCR_LLM_TIMEOUT or provider timeout_sec",
        }] },
      },
    }
    for (const report of [fromAttempt, fromCoverage]) {
      expect(diagnoseFromReport(report)).toEqual({ message: "LLM 请求超时（timeout）", llmFailure: true })
    }
  })

  it("does not alert when the review task reaches its own deadline", () => {
    const report = {
      manifest: {
        coverage: { failed: [{ classification: "timeout", reason: "file review exhausted its task deadline (--timeout)" }] },
      },
      retry_report: { requests: [{ outcome: "cancelled", attempts: [{ outcome: "error", error_class: "timeout" }] }] },
    }
    expect(diagnoseFromReport(report)).toMatchObject({ message: expect.stringContaining("审核超时"), llmFailure: false })
  })

  it("uses a failed report's message if there are no structured diagnostics", () => {
    const message = "Review failed: 0 finding(s); 7 of 7 selected item(s) failed."
    expect(diagnoseFromReport({ status: "failed", message })).toEqual({ message, llmFailure: false })
    expect(diagnoseFromReport({ manifest: { terminal_state: "failed" }, message })).toEqual({ message, llmFailure: false })
    expect(diagnoseFromReport({ status: "completed", message: "Review complete" })).toBeNull()
  })

  it("tolerates malformed structures", () => {
    expect(diagnoseFromReport({ retry_report: "not-an-object" })).toBeNull()
    expect(diagnoseFromReport({ retry_report: { requests: "not-an-array" } })).toBeNull()
    expect(diagnoseFromReport({ retry_report: { requests: [null, 42] } })).toBeNull()
    expect(diagnoseFromReport({ manifest: { coverage: { failed: [null, "x"] } } })).toBeNull()
    expect(diagnoseFromReport({ manifest: { coverage: { failed: [{ classification: 123 }] } } })).toBeNull()
  })
})

describe("diagnoseFromOutputText", () => {
  it("never reports OCR's success line as the failure reason (the #105 bug)", () => {
    // 实测：OCR stderr 第一行是成功提示，真因在最后一行
    const stderr = [
      "[ocr] Results written to /app/data/reviews/105.json",
      "{",
      '  "status": "failed",',
      "}",
      "[ocr] Session: f04c0919-9944-4771-99a5-e705bd93d7eb (retry with: --resume f04c0919)",
      "Error: review failed: all 7 file review(s) failed — check your LLM configuration and API key",
    ].join("\n")
    const d = diagnoseFromOutputText(stderr, 1)
    expect(d.message).not.toContain("Results written to")
    expect(d.message).toContain("all 7 file review(s) failed")
  })

  it("reports a missing provider configuration as an LLM failure", () => {
    const stderr =
      'Error: resolve LLM endpoint: resolve OCR config file: provider "site-llm-1" is set but not configured in custom_providers section'
    const d = diagnoseFromOutputText(stderr, 1)
    expect(d.message).toContain("LLM 配置无效")
    expect(d.llmFailure).toBe(true)
  })

  it("reports a missing api key as an LLM failure", () => {
    const stderr =
      "Error: resolve LLM endpoint: resolve OCR config file: provider \"site-llm-1\" has no api_key or api_key_cmd configured and no environment variable fallback found"
    const d = diagnoseFromOutputText(stderr, 1)
    expect(d.message).toContain("LLM 配置无效")
    expect(d.llmFailure).toBe(true)
  })

  it("reports an invalid commit ref as a scope problem, not an LLM failure", () => {
    const stderr =
      'Error: --commit value "deadbeef" is not a valid commit ref: fatal: Needed a single revision'
    const d = diagnoseFromOutputText(stderr, 1)
    expect(d.message).toContain("审核范围无效")
    expect(d.llmFailure).toBe(false)
  })

  it("still classifies 401 / 429 / connection errors", () => {
    expect(diagnoseFromOutputText("Error: 401 Unauthorized", 1).message).toContain("认证失败")
    expect(diagnoseFromOutputText("Error: 429 rate limit exceeded", 1).message).toContain("限流")
    expect(diagnoseFromOutputText("Error: dial tcp: connection refused", 1).message).toContain("连接失败")
  })

  it("does not match a bare 429 inside a sha256 hex digest", () => {
    // 旧实现对整段 combined（含报告 JSON 的哈希）匹配 /429/，
    // 会因哈希里偶然出现 "429" 而误报「限流」。
    const text =
      "logical_request_id f9158ec8db625b98f0ec7429eae6cf33b047bc199f827fa04e291a22fa727528"
    const d = diagnoseFromOutputText(text, 1)
    expect(d.message).not.toContain("限流")
  })

  it("falls back to the last non-empty line when there is no Error: line", () => {
    const d = diagnoseFromOutputText("[ocr] Results written to x.json\n\nsome trailing detail", 1)
    expect(d.message).toContain("some trailing detail")
  })

  it("handles empty output", () => {
    const d = diagnoseFromOutputText("", 1)
    expect(d.message).toContain("无输出")
    expect(diagnoseFromOutputText("[ocr] Results written to x.json", 1)).toEqual(d)
  })
})
