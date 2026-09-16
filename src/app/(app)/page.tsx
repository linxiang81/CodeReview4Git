import { redirect } from "next/navigation"
import { getSessionUser } from "@/lib/auth"

export default async function Home() {
  const user = await getSessionUser()
  if (!user) redirect("/login")
  if (user.mustChangePassword) redirect("/change-password")
  return (
    <div className="flex min-h-screen items-center justify-center">
      <p className="text-muted-foreground">仪表盘建设中</p>
    </div>
  )
}
