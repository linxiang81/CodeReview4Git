import { describe, expect, it, vi, beforeEach, afterEach } from "vitest"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { encryptSecret } from "./crypto"
import { ensureSiteProvider, providerNameFor } from "./ocr-config"

process.env.CRED_MASTER_KEY = "11".repeat(32)

const fakeHome = "/fake/home"
const cfgPath = path.join(fakeHome, ".opencodereview", "config.json")
const tmpPath = `${cfgPath}.tmp`

let written: { path: string; data: string } | null = null
let renamed: { from: string; to: string } | null = null
let fixture: string

beforeEach(() => {
  fixture = JSON.stringify({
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
  renamed = null
  vi.spyOn(os, "homedir").mockReturnValue(fakeHome)
  vi.spyOn(fs, "readFileSync").mockImplementation((p: unknown) => {
    if (p === cfgPath) return fixture
    throw new Error(`unexpected readFileSync: ${String(p)}`)
  })
  vi.spyOn(fs, "writeFileSync").mockImplementation((p: unknown, data: unknown) => {
    written = { path: String(p), data: String(data) }
  })
  vi.spyOn(fs, "renameSync").mockImplementation((from: unknown, to: unknown) => {
    renamed = { from: String(from), to: String(to) }
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

function readWritten(): Record<string, unknown> {
  expect(written).not.toBeNull()
  return JSON.parse(written!.data) as Record<string, unknown>
}

describe("ensureSiteProvider", () => {
  it("upserts site provider with stream extra_body and timeout_sec", () => {
    ensureSiteProvider({
      id: 1,
      name: "MiniMax-M3@9router",
      baseUrl: "https://llm.example.com/v1",
      apiKeyEnc: encryptSecret("sk-real"),
      modelName: "minimax-cn/MiniMax-M3",
    })

    const cfg = readWritten()
    const providers = cfg.custom_providers as Record<string, Record<string, unknown>>
    expect(providers["site-llm-1"]).toEqual({
      api_key: "sk-real",
      url: "https://llm.example.com/v1",
      protocol: "openai",
      model: "minimax-cn/MiniMax-M3",
      extra_body: { stream: true },
      timeout_sec: 600,
    })
  })

  it("preserves unrelated providers and top-level keys, overwriting stale fields", () => {
    ensureSiteProvider({
      id: 1,
      name: "x",
      baseUrl: "https://new.example/v1",
      apiKeyEnc: encryptSecret("sk-new"),
      modelName: "new-model",
    })

    const cfg = readWritten()
    const providers = cfg.custom_providers as Record<string, Record<string, unknown>>
    expect(providers._init).toEqual({ url: "https://example.com/v1" })
    expect(providers["site-llm-1"].model).toBe("new-model")
    expect(cfg.language).toBe("简体中文")
    expect(cfg.llm).toEqual({})
  })

  it("creates custom_providers when missing and appends a new provider id", () => {
    fixture = JSON.stringify({ language: "简体中文", llm: {} })

    ensureSiteProvider({
      id: 7,
      name: "another",
      baseUrl: "https://another.example/v1",
      apiKeyEnc: encryptSecret("sk-7"),
      modelName: "m-7",
    })

    const cfg = readWritten()
    const providers = cfg.custom_providers as Record<string, Record<string, unknown>>
    expect(Object.keys(providers)).toEqual(["site-llm-7"])
    expect(providers["site-llm-7"].extra_body).toEqual({ stream: true })
    expect(providers["site-llm-7"].timeout_sec).toBe(600)
  })

  it.each([["日本語", "日本語"], ["", undefined]])("applies the site language %j", (language, expected) => {
    ensureSiteProvider({
      id: 1,
      name: "x",
      baseUrl: "https://example.com/v1",
      apiKeyEnc: encryptSecret("sk"),
      modelName: "m",
    }, language)

    expect(readWritten().language).toBe(expected)
  })

  it("writes atomically via tmp file + rename", () => {
    ensureSiteProvider({
      id: 2,
      name: "x",
      baseUrl: "https://x.example/v1",
      apiKeyEnc: encryptSecret("sk"),
      modelName: "m",
    })

    expect(written!.path).toBe(tmpPath)
    expect(renamed).toEqual({ from: tmpPath, to: cfgPath })
  })
})

describe("providerNameFor", () => {
  it("maps llm id to site provider name", () => {
    expect(providerNameFor(1)).toBe("site-llm-1")
    expect(providerNameFor(42)).toBe("site-llm-42")
  })
})
