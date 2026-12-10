"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import {
  LayoutDashboard,
  FolderGit2,
  GitBranch,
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

/**
 * 侧边栏分组：组内不设标题，仅用分割线区分。
 * 过滤后为空的组会被整体跳过（含其分割线），避免出现孤立的横线。
 */
const NAV_GROUPS: NavItem[][] = [
  [
    { href: "/", label: "仪表盘", icon: LayoutDashboard, anonymousVisible: true },
    { href: "/reviews", label: "审核记录", icon: ClipboardList, anonymousVisible: true },
    { href: "/reports", label: "代码提交", icon: CalendarRange },
  ],
  [
    { href: "/projects", label: "项目管理", icon: FolderGit2 },
    { href: "/git-connections", label: "Git 连接", icon: GitBranch, adminOnly: true },
    { href: "/llm-configs", label: "LLM 配置", icon: Settings, adminOnly: true },
    { href: "/notification-configs", label: "通知配置", icon: Bell, adminOnly: true },
    { href: "/users", label: "用户管理", icon: Users, adminOnly: true },
    { href: "/settings", label: "系统设置", icon: Settings, adminOnly: true },
  ],
  [{ href: "/profile", label: "个人设置", icon: UserRound }],
]

export function SidebarNav({ isAdmin, anonymous }: { isAdmin: boolean; anonymous?: boolean }) {
  const pathname = usePathname()
  const visible = (i: NavItem) => {
    if (anonymous) return !!i.anonymousVisible
    return !i.adminOnly || isAdmin
  }
  const groups = NAV_GROUPS.map((g) => g.filter(visible)).filter((g) => g.length > 0)
  return (
    <nav className="flex flex-col gap-1">
      {groups.map((group, gi) => (
        <div key={gi} className="flex flex-col gap-1">
          {gi > 0 && <div className="my-2 border-t" />}
          {group.map((item) => {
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
        </div>
      ))}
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
