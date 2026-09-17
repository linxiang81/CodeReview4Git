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
 */
export function ensureSiteProvider(llm: SiteLlmRow): void {
  const cfgPath = path.join(os.homedir(), ".opencodereview", "config.json")
  const cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"))
  cfg.custom_providers = cfg.custom_providers ?? {}
  cfg.custom_providers[`site-llm-${llm.id}`] = {
    api_key: decryptSecret(llm.apiKeyEnc),
    url: llm.baseUrl,
    protocol: "openai",
    model: llm.modelName,
  }
  // 原子写入：临时文件 + rename，避免与 OCR 进程读取竞争
  const tmp = cfgPath + ".tmp"
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2))
  fs.renameSync(tmp, cfgPath)
}

export function providerNameFor(llmId: number): string {
  return `site-llm-${llmId}`
}
