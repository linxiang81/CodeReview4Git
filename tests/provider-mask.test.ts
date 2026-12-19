import { describe, expect, it } from "vitest"
import { maskSiteLlmProviderDeep } from "@/lib/provider-mask"

describe("maskSiteLlmProviderDeep", () => {
  it("recursively masks site-llm-<id> in nested strings, arrays and objects", () => {
    const input = {
      meta: { model: "site-llm-12", message: "provider site-llm-34 is not configured" },
      comments: [{ content: "call site-llm-56 failed", existingCode: "ok" }],
      files: ["site-llm-78/file.ts"],
      count: 3,
      empty: null,
    }
    expect(maskSiteLlmProviderDeep(input)).toEqual({
      meta: { model: "site-llm", message: "provider site-llm is not configured" },
      comments: [{ content: "call site-llm failed", existingCode: "ok" }],
      files: ["site-llm/file.ts"],
      count: 3,
      empty: null,
    })
  })

  it("leaves non-string primitives and unrelated strings untouched", () => {
    expect(maskSiteLlmProviderDeep("site-llm-abcdef")).toBe("site-llm-abcdef")
    expect(maskSiteLlmProviderDeep(42)).toBe(42)
    expect(maskSiteLlmProviderDeep(null)).toBeNull()
  })
})
