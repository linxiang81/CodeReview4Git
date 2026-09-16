import { proxyToViewer } from "@/lib/viewer-proxy"

export const dynamic = "force-dynamic"

async function handle(request: Request, ctx: RouteContext<"/r/[[...path]]">) {
  const { path } = await ctx.params
  const suffix = (path ?? []).map((p) => `/${p}`).join("")
  return proxyToViewer(request, `/r${suffix}`)
}

export const GET = handle
export const POST = handle
export const HEAD = handle
