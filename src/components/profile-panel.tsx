"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { LogOut } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"

type ProfileUser = {
  username: string
  displayName: string
  email: string | null
  role: "admin" | "user"
}

export function ProfilePanel({ user }: { user: ProfileUser }) {
  const router = useRouter()
  const [currentPassword, setCurrentPassword] = useState("")
  const [newPassword, setNewPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [pwdMsg, setPwdMsg] = useState<string | null>(null)
  const [pwdError, setPwdError] = useState<string | null>(null)
  const [changing, setChanging] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)

  async function changePassword(e: React.FormEvent) {
    e.preventDefault()
    if (newPassword !== confirm) {
      setPwdError("两次输入的新密码不一致")
      return
    }
    setChanging(true)
    setPwdError(null)
    setPwdMsg(null)
    try {
      const res = await fetch("/api/auth/change-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      })
      const data = await res.json()
      if (!res.ok) {
        setPwdError(data.error ?? "修改失败")
        return
      }
      setPwdMsg("密码已修改")
      setCurrentPassword("")
      setNewPassword("")
      setConfirm("")
      router.refresh()
    } finally {
      setChanging(false)
    }
  }

  async function logout() {
    setLoggingOut(true)
    try {
      await fetch("/api/auth/logout", { method: "POST" })
      router.push("/login")
      router.refresh()
    } finally {
      setLoggingOut(false)
    }
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">基本信息</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <Label>用户名</Label>
            <p className="text-sm">{user.username}</p>
          </div>
          <div className="space-y-2">
            <Label>显示名</Label>
            <p className="text-sm">{user.displayName}</p>
          </div>
          <div className="space-y-2">
            <Label>邮箱</Label>
            <p className="text-sm">{user.email ?? "-"}</p>
          </div>
          <div className="space-y-2">
            <Label>角色</Label>
            <p className="text-sm">
              <Badge variant={user.role === "admin" ? "default" : "secondary"}>
                {user.role === "admin" ? "管理员" : "用户"}
              </Badge>
            </p>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">修改密码</CardTitle>
          <CardDescription>新密码至少 8 位</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={changePassword} className="grid max-w-xl gap-4">
            <div className="space-y-2">
              <Label htmlFor="p-current">当前密码</Label>
              <Input
                id="p-current"
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-new">新密码</Label>
              <Input
                id="p-new"
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                minLength={8}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-confirm">确认新密码</Label>
              <Input
                id="p-confirm"
                type="password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                minLength={8}
                required
              />
            </div>
            {pwdError && <p className="text-sm text-destructive">{pwdError}</p>}
            {pwdMsg && <p className="text-sm text-muted-foreground">{pwdMsg}</p>}
            <div>
              <Button type="submit" disabled={changing}>
                {changing ? "提交中…" : "确认修改"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">退出登录</CardTitle>
          <CardDescription>退出当前会话并返回登录页</CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="destructive" onClick={logout} disabled={loggingOut} className="gap-2">
            <LogOut className="size-4" />
            {loggingOut ? "退出中…" : "退出登录"}
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}
