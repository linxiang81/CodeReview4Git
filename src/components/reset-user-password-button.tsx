"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

export function ResetUserPasswordButton({
  userId,
  username,
  disabled,
}: {
  userId: number
  username: string
  disabled?: boolean
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [confirm, setConfirm] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [newPassword, setNewPassword] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const matched = confirm.length > 0 && confirm === username

  function handleOpenChange(next: boolean) {
    setOpen(next)
    if (next) {
      setConfirm("")
      setError(null)
      setNewPassword(null)
      setCopied(false)
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!matched) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/users/${userId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resetPassword: true, confirmUsername: confirm }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "重置失败")
        return
      }
      setNewPassword(data.password ?? null)
      router.refresh()
    } finally {
      setLoading(false)
    }
  }

  async function copyPassword() {
    if (!newPassword) return
    try {
      await navigator.clipboard.writeText(newPassword)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setError("复制失败，请手动选择复制")
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" disabled={disabled}>
          重置密码
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        {newPassword === null ? (
          <>
            <DialogHeader>
              <DialogTitle>重置密码 - {username}</DialogTitle>
              <DialogDescription>
                将生成 12 位随机密码，旧密码立即失效且该用户所有会话被注销，下次登录需修改密码。
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={submit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor={`rp-confirm-${userId}`}>
                  请输入目标用户名 <span className="font-mono">{username}</span> 以确认
                </Label>
                <Input
                  id={`rp-confirm-${userId}`}
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  autoComplete="off"
                  placeholder={username}
                  className={
                    confirm.length > 0 && !matched ? "border-destructive" : undefined
                  }
                />
                {confirm.length > 0 && !matched && (
                  <p className="text-xs text-destructive">用户名不一致</p>
                )}
              </div>
              {error && <p className="text-sm text-destructive">{error}</p>}
              <DialogFooter>
                <Button type="submit" disabled={loading || !matched}>
                  {loading ? "重置中…" : "确认重置"}
                </Button>
              </DialogFooter>
            </form>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>密码已重置</DialogTitle>
              <DialogDescription>
                新密码仅本次显示，请立即复制并告知用户 {username}。
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <Input value={newPassword} readOnly className="font-mono" />
                <Button variant="outline" size="sm" onClick={copyPassword}>
                  {copied ? "已复制" : "复制"}
                </Button>
              </div>
              <DialogFooter>
                <Button variant="outline" size="sm" onClick={() => handleOpenChange(false)}>
                  完成
                </Button>
              </DialogFooter>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
