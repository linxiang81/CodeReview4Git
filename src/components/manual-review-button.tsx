"use client"

import { useEffect, useState } from "react"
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

export function ManualReviewButton({ projectId }: { projectId: number }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [branches, setBranches] = useState<string[]>([])
  const [fromBranch, setFromBranch] = useState("")
  const [toBranch, setToBranch] = useState("")
  const [fromCommit, setFromCommit] = useState("")
  const [toCommit, setToCommit] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    fetch(`/api/projects/${projectId}/branches`)
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled) setBranches(d.branches ?? [])
      })
      .catch(() => {
        if (!cancelled) setBranches([])
      })
    return () => {
      cancelled = true
    }
  }, [open, projectId])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setLoading(true)
    setError(null)
    try {
      // 提交前 trim（后端也会 trim，这里 trim 只是不让空白字符进请求体；
      // 输入框的值在 onBlur 时已回写为 trim 后的结果）
      const body =
        tab === "branch"
          ? { mode: "branch", fromBranch: fromBranch.trim(), toBranch: toBranch.trim() }
          : { mode: "commit", fromCommit: fromCommit.trim() || undefined, toCommit: toCommit.trim() }
      const res = await fetch(`/api/projects/${projectId}/reviews`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "创建失败")
        return
      }
      setOpen(false)
      router.push(`/reviews/${data.recordId}`)
    } finally {
      setLoading(false)
    }
  }

  const [tab, setTab] = useState("branch")

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          手动审核
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>手动发起审核</DialogTitle>
          <DialogDescription>分支比较使用 merge-base 语义：审「目标分支」相对「基准分支」的变更</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="branch">分支比较</TabsTrigger>
              <TabsTrigger value="commit">Commit 对比</TabsTrigger>
            </TabsList>
            <TabsContent value="branch" className="space-y-4 pt-2">
              <div className="space-y-2">
                <Label>基准分支（from）</Label>
                <Select value={fromBranch || undefined} onValueChange={setFromBranch}>
                  <SelectTrigger>
                    <SelectValue placeholder="选择基准分支" />
                  </SelectTrigger>
                  <SelectContent>
                    {branches.map((b) => (
                      <SelectItem key={b} value={b}>
                        {b}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>目标分支（to）</Label>
                <Select value={toBranch || undefined} onValueChange={setToBranch}>
                  <SelectTrigger>
                    <SelectValue placeholder="选择目标分支" />
                  </SelectTrigger>
                  <SelectContent>
                    {branches.map((b) => (
                      <SelectItem key={b} value={b}>
                        {b}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </TabsContent>
            <TabsContent value="commit" className="space-y-4 pt-2">
              <div className="space-y-2">
                <Label htmlFor="from-commit">起始 commit（可选）</Label>
                <Input
                  id="from-commit"
                  placeholder="留空 = 只审目标 commit 这一次提交"
                  value={fromCommit}
                  onChange={(e) => setFromCommit(e.target.value)}
                  // 粘贴常带首尾空白，离开输入框时回写 trim 后的值
                  onBlur={() => setFromCommit((v) => v.trim())}
                />
                <p className="text-xs text-muted-foreground">
                  填写后审「起始 commit → 目标 commit」区间的全部变更，与 push 触发的审核范围一致。
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="to-commit">目标 commit</Label>
                <Input
                  id="to-commit"
                  placeholder="例如 a659b9f"
                  value={toCommit}
                  onChange={(e) => setToCommit(e.target.value)}
                  // 粘贴常带首尾空白，离开输入框时回写 trim 后的值
                  onBlur={() => setToCommit((v) => v.trim())}
                  required
                />
              </div>
            </TabsContent>
          </Tabs>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="submit" disabled={loading}>
              {loading ? "提交中…" : "入队审核"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
