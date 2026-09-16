"use client"

import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import {
  LayoutDashboard,
  FolderGit2,
  ClipboardList,
  CalendarRange,
  Settings,
  Users,
  LogOut,
  KeyRound,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

type NavItem = { href: string; label: string; icon: React.ComponentType<{ className?: string }>; adminOnly?: boolean }

const NAV_ITEMS: NavItem[] = [
  { href: "/", label: "仪表盘", icon: LayoutDashboard },
  { href: "/projects", label: "项目管理", icon: FolderGit2 },
  { href: "/reviews", label: "审核记录", icon: ClipboardList },
  { href: "/weekly", label: "周报", icon: CalendarRange },
  { href: "/llm-configs", label: "LLM 配置", icon: Settings, adminOnly: true },
  { href: "/settings", label: "系统设置", icon: Settings, adminOnly: true },
  { href: "/users", label: "用户管理", icon: Users, adminOnly: true },
]

export function SidebarNav({ isAdmin }: { isAdmin: boolean }) {
  const pathname = usePathname()
  const items = NAV_ITEMS.filter((i) => !i.adminOnly || isAdmin)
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
    </nav>
  )
}

export function LogoutButton() {
  const router = useRouter()
  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" })
    router.push("/login")
    router.refresh()
  }
  return (
    <Button variant="ghost" size="sm" onClick={logout} className="gap-2">
      <LogOut className="size-4" />
      退出登录
    </Button>
  )
}

export function ChangePasswordLink() {
  return (
    <Button variant="ghost" size="sm" asChild className="gap-2">
      <Link href="/change-password">
        <KeyRound className="size-4" />
        修改密码
      </Link>
    </Button>
  )
}
