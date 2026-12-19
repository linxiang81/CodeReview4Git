/** 内部 provider 名 `site-llm-<llmConfigId>` → 脱敏为 `site-llm`，避免向匿名访问者泄漏内部配置 id */
const SITE_LLM_PROVIDER_RE = /site-llm-\d+/g

export function maskSiteLlmProvider(text: string): string {
  return text.replace(SITE_LLM_PROVIDER_RE, "site-llm")
}

/** 递归掩码 JSON 值所有字符串里的 site-llm-<id>（对象/数组逐层处理，非字符串原样返回） */
export function maskSiteLlmProviderDeep<T>(value: T): T {
  if (typeof value === "string") return maskSiteLlmProvider(value) as T
  if (Array.isArray(value)) return value.map((v) => maskSiteLlmProviderDeep(v)) as T
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = maskSiteLlmProviderDeep(v)
    return out as T
  }
  return value
}
