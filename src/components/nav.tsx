"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import {
  LayoutDashboard,
  FolderGit2,
  ClipboardList,
  CalendarRange,
  Settings,
  Bell,
  Users,
  UserRound,
  LogIn,
} from "lucide-react"
import { cn } from "@/lib/utils"

type NavItem = {
  href: string
  label: string
  icon: React.ComponentType<{ className?: string }>
  adminOnly?: boolean
  anonymousVisible?: boolean
}

const NAV_ITEMS: NavItem[] = [
  { href: "/", label: "仪表盘", icon: LayoutDashboard, anonymousVisible: true },
  { href: "/projects", label: "项目管理", icon: FolderGit2 },
  { href: "/reviews", label: "审核记录", icon: ClipboardList, anonymousVisible: true },
  { href: "/reports", label: "代码提交", icon: CalendarRange },
  { href: "/llm-configs", label: "LLM 配置", icon: Settings, adminOnly: true },
  { href: "/notification-configs", label: "通知配置", icon: Bell, adminOnly: true },
  { href: "/settings", label: "系统设置", icon: Settings, adminOnly: true },
  { href: "/users", label: "用户管理", icon: Users, adminOnly: true },
  { href: "/profile", label: "个人设置", icon: UserRound },
]

export function SidebarNav({ isAdmin, anonymous }: { isAdmin: boolean; anonymous?: boolean }) {
  const pathname = usePathname()
  const items = NAV_ITEMS.filter((i) => {
    if (anonymous) return i.anonymousVisible
    return !i.adminOnly || isAdmin
  })
  return (
    <nav className="flex flex-col gap-1">
      {items.map((item) => {
        const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href)
        return (
          <Link
            key={item.href}
            href={item.href}
            className={cn(
              "flex items-center gap-3 rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground",
              active && "bg-accent font-medium text-accent-foreground",
            )}
          >
            <item.icon className="size-4" />
            {item.label}
          </Link>
        )
      })}
      {anonymous && (
        <>
          <div className="my-2 border-t" />
          <Link
            href="/login"
            className="flex items-center gap-3 rounded-md px-3 py-2 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          >
            <LogIn className="size-4" />
            登录
          </Link>
        </>
      )}
    </nav>
  )
}
