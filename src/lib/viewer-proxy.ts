import { getSessionUser } from "@/lib/auth"
import { getSettingWithDefault, SETTING_KEYS } from "@/lib/settings"

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "content-encoding",
  "content-length",
])

function viewerOrigin(): string {
  const port = getSettingWithDefault(SETTING_KEYS.ocrViewerPort, "5483")
  return `http://localhost:${port}`
}

export async function proxyToViewer(
  request: Request,
  upstreamPath: string,
): Promise<Response> {
  const user = await getSessionUser()
  if (!user) {
    return new Response(JSON.stringify({ error: "未登录" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    })
  }

  const incoming = new URL(request.url)
  const target = `${viewerOrigin()}${upstreamPath}${incoming.search}`

  const headers: Record<string, string> = {
    host: new URL(viewerOrigin()).host,
    accept: request.headers.get("accept") ?? "*/*",
  }
  const cookie = request.headers.get("cookie")
  if (cookie) headers.cookie = cookie

  let body: undefined | ReadableStream
  if (request.method === "POST" || request.method === "PUT") {
    body = request.body ?? undefined
    const ct = request.headers.get("content-type")
    if (ct) headers["content-type"] = ct
  }

  const upstream = await fetch(target, {
    method: request.method,
    headers,
    body,
    redirect: "manual",
    // @ts-expect-error undici 专用选项
    duplex: body ? "half" : undefined,
  })

  const outHeaders = new Headers()
  upstream.headers.forEach((value, key) => {
    if (!HOP_BY_HOP.has(key.toLowerCase())) {
      outHeaders.set(key, value)
    }
  })
  const location = upstream.headers.get("location")
  if (location) {
    // viewer 返回 302 时改写为本站代理路径
    try {
      const loc = new URL(location, viewerOrigin())
      outHeaders.set("location", loc.pathname + loc.search)
    } catch {
      // 保留原样
    }
  }

  return new Response(upstream.body, {
    status: upstream.status,
    headers: outHeaders,
  })
}
