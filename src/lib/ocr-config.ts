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
 * 把站点 LLM 配置写进**本次审核专属**的 OCR_HOME，而不是用户的全局
 * `~/.opencodereview/config.json`。
 *
 * 为什么不再写全局配置：OCR 的 config.json 是「读-改-写」的东西，
 * 每次审核都改同一份文件，将来并行跑多个审核时两个任务会互相覆盖对方的
 * provider（OCR 在进程启动时才读 config.json，覆盖窗口正好落在启动瞬间）。
 * 每个审核一个独立 OCR_HOME 后，各自读写自己的副本，天然隔离。
 *
 * 以全局配置为底（复制一份），再叠加本次审核需要的两处：
 * - `custom_providers.site-llm-<id>`：项目级 LLM 配置（不同 Key/URL/模型），
 *   由 `--provider`/`--model` 选用。实测 provider 里的 pinned 凭据优先于
 *   `OCR_LLM_*` 环境变量，这是「项目级隔离」能成立的原因。
 * - `language`：站点设置了审核语言时覆盖；未设置/已清空时保留全局的值。
 *
 * 复制全局配置（而不是只写 provider）是为了不改变既有行为：用户全局配置里的
 * language、mcp_servers 等设置仍然生效。全局文件本身只读，不再被本流程修改。
 *
 * 所有站点 LLM 统一附带：
 * - `extra_body.stream: true` —— OCR 走 NewStreaming（SSE）并重组完整响应。
 *   网关前置 Cloudflare 的 Proxy Read Timeout 为 125s：非流式请求在整段生成
 *   期间无字节到达，超时即被 524 切断；流式下每个到达的 chunk 都重置该窗口。
 * - `timeout_sec: 600` —— 单请求兜底上限（思考模型单请求可达数分钟）。
 */
export function writeOcrHomeConfig(
  ocrHome: string,
  llm: SiteLlmRow,
  language: string | null = null,
): void {
  const cfg = readGlobalConfigAsBase()
  const providers = (cfg.custom_providers as Record<string, unknown> | undefined) ?? {}
  providers[providerNameFor(llm.id)] = {
    api_key: decryptSecret(llm.apiKeyEnc),
    url: llm.baseUrl,
    protocol: "openai",
    model: llm.modelName,
    extra_body: { stream: true },
    timeout_sec: 600,
  }
  cfg.custom_providers = providers

  applyLanguage(cfg, language)

  fs.mkdirSync(ocrHome, { recursive: true })
  fs.writeFileSync(path.join(ocrHome, "config.json"), JSON.stringify(cfg, null, 2))
}

/** 读全局配置作底；文件缺失/损坏时退回空配置（不因用户配置异常而阻断审核）。 */
function readGlobalConfigAsBase(): Record<string, unknown> {
  const cfgPath = path.join(os.homedir(), ".opencodereview", "config.json")
  try {
    return JSON.parse(fs.readFileSync(cfgPath, "utf8")) as Record<string, unknown>
  } catch {
    return {}
  }
}

/**
 * 语言：`null`（从未配置）与空串（已清空）都表示「不覆盖」，沿用全局值；
 * 非空则覆盖。
 *
 * 旧实现把覆盖值写进全局配置并用 `codeReview4GitLanguage` 记原值以便还原。
 * 现在全局配置只读、不写，于是残留的 `codeReview4GitLanguage` 可能是上一版
 * 留下的污染——复制时按它记的 previous 还原一次，并把这个标记从副本里去掉。
 */
function applyLanguage(cfg: Record<string, unknown>, language: string | null): void {
  const override = cfg.codeReview4GitLanguage as
    | { previous?: string | null; applied?: string }
    | undefined
  if (override) {
    const ownsLanguage =
      typeof override.applied === "string" && cfg.language === override.applied
    if (ownsLanguage) {
      if (typeof override.previous === "string") cfg.language = override.previous
      else delete cfg.language
    }
    delete cfg.codeReview4GitLanguage
  }

  const applied = language?.trim()
  if (applied) cfg.language = applied
}

/**
 * 把项目级自定义提示词写入本次审核专属 OCR_HOME，返回文件绝对路径（供 --background-file）。
 * 空/纯空白返回 null；写文件失败抛出，由调用方决定是否阻断审核。
 */
export function writeReviewPromptFile(ocrHome: string, prompt: string | null | undefined): string | null {
  const text = prompt?.trim()
  if (!text) return null
  fs.mkdirSync(ocrHome, { recursive: true })
  const file = path.join(ocrHome, "review-prompt.md")
  fs.writeFileSync(file, text, "utf8")
  return path.resolve(file)
}

export function providerNameFor(llmId: number): string {
  return `site-llm-${llmId}`
}
