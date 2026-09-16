import { redirect } from "next/navigation"
import { getSessionUser } from "@/lib/auth"
import { SidebarNav, LogoutButton, ChangePasswordLink } from "@/components/nav"

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser()
  if (!user) redirect("/login")
  if (user.mustChangePassword) redirect("/change-password")

  return (
    <div className="flex min-h-screen">
      <aside className="hidden w-56 shrink-0 flex-col border-r bg-sidebar md:flex">
        <div className="flex h-14 items-center border-b px-4">
          <span className="text-sm font-semibold">CodeReview4Git</span>
        </div>
        <div className="flex-1 overflow-y-auto p-3">
          <SidebarNav isAdmin={user.role === "admin"} />
        </div>
        <div className="border-t p-3">
          <p className="mb-2 px-3 text-xs text-muted-foreground">
            {user.displayName}（{user.role === "admin" ? "管理员" : "用户"}）
          </p>
          <div className="flex flex-col gap-1">
            <ChangePasswordLink />
            <LogoutButton />
          </div>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center border-b px-6 md:hidden">
          <span className="text-sm font-semibold">CodeReview4Git</span>
          <div className="ml-auto">
            <LogoutButton />
          </div>
        </header>
        <main className="flex-1 p-6">{children}</main>
      </div>
    </div>
  )
}
