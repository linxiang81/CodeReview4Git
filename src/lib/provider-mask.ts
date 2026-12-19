/** 内部 provider 名 `site-llm-<llmConfigId>` → 脱敏为 `site-llm`，避免向匿名访问者泄漏内部配置 id */
const SITE_LLM_PROVIDER_RE = /site-llm-\d+/g

export function maskSiteLlmProvider(text: string): string {
  return text.replace(SITE_LLM_PROVIDER_RE, "site-llm")
}
