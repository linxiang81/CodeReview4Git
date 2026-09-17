import { redirect } from "next/navigation"
import { getSessionUser } from "@/lib/auth"
import { ProfilePanel } from "@/components/profile-panel"

export const dynamic = "force-dynamic"

export default async function ProfilePage() {
  const me = await getSessionUser()
  if (!me) redirect("/login")

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">个人设置</h1>
      <ProfilePanel
        user={{
          username: me.username,
          displayName: me.displayName,
          email: me.email,
          role: me.role,
        }}
      />
    </div>
  )
}
