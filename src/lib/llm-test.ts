export type LlmConnectionTarget = {
  baseUrl: string
  apiKey: string
  modelName: string
}

export type LlmTestResult = {
  ok: boolean
  message: string
}

export async function testLlmConnection(target: LlmConnectionTarget): Promise<LlmTestResult> {
  const url = target.baseUrl.replace(/\/+$/, "") + "/chat/completions"
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${target.apiKey}` },
      body: JSON.stringify({
        model: target.modelName,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 8,
      }),
      signal: AbortSignal.timeout(40000),
    })
    if (res.status === 401 || res.status === 403) {
      return { ok: false, message: `认证失败 (HTTP ${res.status})` }
    }
    if (!res.ok) {
      return { ok: false, message: `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}` }
    }
    return { ok: true, message: `连接成功（模型 ${target.modelName}）` }
  } catch (e) {
    return { ok: false, message: `连接失败: ${(e as Error).message}` }
  }
}
