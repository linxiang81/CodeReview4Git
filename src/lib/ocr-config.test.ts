import { describe, expect, it, vi, beforeEach, afterEach } from "vitest"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { encryptSecret } from "./crypto"
import { writeOcrHomeConfig, providerNameFor } from "./ocr-config"

process.env.CRED_MASTER_KEY = "11".repeat(32)

const fakeHome = "/fake/home"
const globalCfgPath = path.join(fakeHome, ".opencodereview", "config.json")

let written: { path: string; data: string } | null = null
let globalFixture: string | null

beforeEach(() => {
  globalFixture = JSON.stringify({
    language: "简体中文",
    custom_providers: {
      _init: { url: "https://example.com/v1" },
      "site-llm-1": {
        api_key: "stale-key",
        url: "https://old.example/v1",
        protocol: "openai",
        model: "old-model",
      },
    },
    llm: {},
  })
  written = null
  vi.spyOn(os, "homedir").mockReturnValue(fakeHome)
  vi.spyOn(fs, "readFileSync").mockImplementation((p: unknown) => {
    if (p === globalCfgPath) {
      if (globalFixture === null) throw new Error("ENOENT")
      return globalFixture
    }
    throw new Error(`unexpected readFileSync: ${String(p)}`)
  })
  vi.spyOn(fs, "writeFileSync").mockImplementation((p: unknown, data: unknown) => {
    written = { path: String(p), data: String(data) }
  })
  vi.spyOn(fs, "mkdirSync").mockImplementation(() => undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

function readWritten(): Record<string, unknown> {
  expect(written).not.toBeNull()
  return JSON.parse(written!.data) as Record<string, unknown>
}

const llm = {
  id: 1,
  name: "MiniMax-M3@9router",
  baseUrl: "https://llm.example.com/v1",
  apiKeyEnc: encryptSecret("sk-real"),
  modelName: "minimax-cn/MiniMax-M3",
}

describe("writeOcrHomeConfig", () => {
  it("写进传入的 OCR_HOME，而不是全局配置", () => {
    writeOcrHomeConfig("/tmp/ocr-home/1", llm)

    expect(written!.path).toBe(path.join("/tmp/ocr-home/1", "config.json"))
  })

  it("upsert 站点 provider，附带 stream extra_body 与 timeout_sec", () => {
    writeOcrHomeConfig("/tmp/ocr-home/1", llm)

    const providers = readWritten().custom_providers as Record<string, Record<string, unknown>>
    expect(providers["site-llm-1"]).toEqual({
      api_key: "sk-real",
      url: "https://llm.example.com/v1",
      protocol: "openai",
      model: "minimax-cn/MiniMax-M3",
      extra_body: { stream: true },
      timeout_sec: 600,
    })
  })

  it("以全局配置为底：保留无关 provider、其它顶层设置与 language", () => {
    writeOcrHomeConfig("/tmp/ocr-home/1", llm)

    const cfg = readWritten()
    const providers = cfg.custom_providers as Record<string, Record<string, unknown>>
    expect(providers._init).toEqual({ url: "https://example.com/v1" })
    expect(cfg.language).toBe("简体中文")
    expect(cfg.llm).toEqual({})
  })

  it("全局配置缺失时退回空配置，不抛错", () => {
    globalFixture = null

    expect(() => writeOcrHomeConfig("/tmp/ocr-home/1", llm)).not.toThrow()
    const providers = readWritten().custom_providers as Record<string, Record<string, unknown>>
    expect(Object.keys(providers)).toEqual(["site-llm-1"])
  })
})

describe("审核语言覆盖", () => {
  function apply(language: string | null) {
    writeOcrHomeConfig("/tmp/ocr-home/1", llm, language)
    return readWritten()
  }

  it("站点设置了语言就覆盖全局值", () => {
    expect(apply("English").language).toBe("English")
    expect(apply("日本語").language).toBe("日本語")
  })

  it("null（从未配置）与空串（已清空）都不覆盖，沿用全局语言", () => {
    expect(apply(null).language).toBe("简体中文")
    expect(apply("").language).toBe("简体中文")
    expect(apply("   ").language).toBe("简体中文")
  })

  it("还原上一版留在全局配置里的语言覆盖标记，并从副本中移除", () => {
    globalFixture = JSON.stringify({
      language: "English",
      codeReview4GitLanguage: { previous: "简体中文", applied: "English" },
      llm: {},
    })

    const cfg = apply(null)
    expect(cfg.language).toBe("简体中文")
    expect(cfg).not.toHaveProperty("codeReview4GitLanguage")
  })

  it("上一版覆盖时全局无原值 → 副本不残留 language", () => {
    globalFixture = JSON.stringify({
      language: "English",
      codeReview4GitLanguage: { previous: null, applied: "English" },
      llm: {},
    })

    expect(apply(null)).not.toHaveProperty("language")
  })
})

describe("providerNameFor", () => {
  it("maps llm id to site provider name", () => {
    expect(providerNameFor(1)).toBe("site-llm-1")
    expect(providerNameFor(42)).toBe("site-llm-42")
  })
})
