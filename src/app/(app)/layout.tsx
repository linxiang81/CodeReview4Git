import { redirect } from "next/navigation"
import { getSessionUser } from "@/lib/auth"
import { getSiteTitle, isAnonymousViewAllowed } from "@/lib/settings"
import { SidebarNav } from "@/components/nav"
import { Toaster } from "@/components/ui/sonner"

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser()
  if (!user && !isAnonymousViewAllowed()) redirect("/login")
  if (user?.mustChangePassword) redirect("/change-password")

  const anonymous = !user
  const siteTitle = getSiteTitle()

  return (
    <div className="flex min-h-screen">
      <aside className="hidden w-56 shrink-0 flex-col border-r bg-sidebar md:flex">
        <div className="flex h-14 items-center border-b px-4">
          <span className="text-sm font-semibold">{siteTitle}</span>
        </div>
        <div className="flex-1 overflow-y-auto p-3">
          <SidebarNav isAdmin={user?.role === "admin"} anonymous={anonymous} />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between border-b px-6 md:hidden">
          <span className="text-sm font-semibold">{siteTitle}</span>
          {anonymous && (
            <a href="/login" className="text-sm text-primary underline">
              登录
            </a>
          )}
        </header>
        <main className="flex-1 p-6">{children}</main>
      </div>
      <Toaster />
    </div>
  )
}
