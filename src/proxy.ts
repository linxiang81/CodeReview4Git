import { NextResponse } from "next/server"
import type { NextRequest } from "next/server"

const PUBLIC_PATHS = ["/login", "/api/auth/login", "/api/webhook"]

// 匿名可访问的页面前缀（是否真正放行由页面层按 allow_anonymous_view 设置判定）；
// "/" 仅精确匹配，避免误放行所有路径
const ANON_PAGE_PATHS = ["/reviews"]

function matches(pathname: string, prefixes: string[]): boolean {
  return prefixes.some((p) => pathname === p || pathname.startsWith(p + "/"))
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  if (matches(pathname, PUBLIC_PATHS)) return NextResponse.next()
  const hasSession = request.cookies.has("cr4g_session")
  if (hasSession) return NextResponse.next()
  // 页面路由放行到服务端渲染，由 (app) 布局/页面按系统设置决定匿名访问或跳转登录
  if (pathname === "/" || matches(pathname, ANON_PAGE_PATHS)) {
    return NextResponse.next()
  }
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "未登录" }, { status: 401 })
  }
  const loginUrl = new URL("/login", request.url)
  return NextResponse.redirect(loginUrl)
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
}
