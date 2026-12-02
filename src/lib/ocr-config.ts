import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { decryptSecret } from "@/lib/crypto"

export type SiteLlmRow = {
  id: number
  name: string
  baseUrl: string
  apiKeyEnc: string
  modelName: string
}

/**
 * OCR v1.12.4 的凭据/模型解析优先级实测：全局 config.json 的
 * custom_providers.<provider>（pinned api_key+model）高于 OCR_LLM_* 环境变量。
 * 因此 worker 在每次审核前把站点 LLM 配置以独立 provider 名
 * `site-llm-<id>` upsert 进全局 config，再用 `--provider`/`--model` 选用，
 * 实现「项目级 LLM 配置」的真实隔离（不同 Key/URL/模型）。
 *
 * 所有站点 LLM（含后续新增）统一附带：
 * - `extra_body.stream: true` —— OCR 读到后走 NewStreaming（SSE）并重组完整响应。
 *   网关前置 Cloudflare 的 Proxy Read Timeout 为 125s：非流式请求在整段生成期间
 *   无字节到达，超 125s 即被 524 切断，openai-go SDK 自动重试（最多 5 次）会成倍
 *   放大单轮耗时；流式下每个到达的 chunk 都重置该窗口。
 * - `timeout_sec: 600` —— 单请求兜底上限。流式下单请求时长≈生成时长（思考模型可达
 *   数分钟），放宽到 10 分钟避免误杀；同时防无进展请求吃满整场审核超时
 *   （app 层 kill 在 reviewTimeoutMinutes+5 分钟）。
 */
export function ensureSiteProvider(llm: SiteLlmRow, language: string | null = null): void {
  const cfgPath = path.join(os.homedir(), ".opencodereview", "config.json")
  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"))
  cfg.custom_providers = cfg.custom_providers ?? {}
  cfg.custom_providers[`site-llm-${llm.id}`] = {
    api_key: decryptSecret(llm.apiKeyEnc),
    url: llm.baseUrl,
    protocol: "openai",
    model: llm.modelName,
    extra_body: { stream: true },
    timeout_sec: 600,
  }
  // OCR 优先读取 config.json 的 language。把覆盖记录和配置一起原子写入。
  const override = cfg.codeReview4GitLanguage
  const ownsLanguage = typeof override?.applied === "string" && cfg.language === override.applied
  const applied = language?.trim()
  if (language === "") {
    if (ownsLanguage) {
      if (typeof override.previous === "string") cfg.language = override.previous
      else delete cfg.language
    }
    delete cfg.codeReview4GitLanguage
  } else if (applied) {
    const previous = ownsLanguage ? override.previous : cfg.language
    cfg.codeReview4GitLanguage = { previous: typeof previous === "string" ? previous : null, applied }
    cfg.language = applied
  }
  // 原子写入：临时文件 + rename，避免与 OCR 进程读取竞争
  const tmp = cfgPath + ".tmp"
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2))
  fs.renameSync(tmp, cfgPath)
}

export function providerNameFor(llmId: number): string {
  return `site-llm-${llmId}`
}
