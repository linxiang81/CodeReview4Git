"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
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
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"

type LlmOption = { id: number; name: string; modelName: string }

export type ProjectDialogProject = {
  id: number
  name: string
  gitUrl: string
  platform: string
  apiBaseUrl: string | null
  defaultBranch: string | null
  authType: string
  llmConfigId: number | null
  status: string
}

export type ProjectDialogNotify = {
  dingtalkUrl: string
  feishuUrl: string
  hasDingtalkSecret: boolean
  hasFeishuSecret: boolean
} | null

const selectClass = "h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"

const STEPS = ["仓库与认证", "审核与 Webhook", "通知渠道"]

function StepIndicator({ current }: { current: number }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      {STEPS.map((label, i) => {
        const n = i + 1
        return (
          <div key={label} className="flex items-center gap-2">
            {n > 1 && <span className="h-px w-6 bg-border" />}
            <span
              className={
                n === current
                  ? "flex items-center gap-1 font-medium text-foreground"
                  : "flex items-center gap-1 text-muted-foreground"
              }
            >
              <span
                className={
                  n === current
                    ? "flex h-5 w-5 items-center justify-center rounded-full bg-primary text-[10px] text-primary-foreground"
                    : "flex h-5 w-5 items-center justify-center rounded-full border text-[10px]"
                }
              >
                {n}
              </span>
              {label}
            </span>
          </div>
        )
      })}
    </div>
  )
}

export function ProjectDialog({
  mode,
  llmOptions,
  project,
  notify,
  trigger,
}: {
  mode: "create" | "edit"
  llmOptions: LlmOption[]
  project?: ProjectDialogProject
  notify?: ProjectDialogNotify
  trigger: React.ReactNode
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState(1)

  // 第 1 步：仓库与认证
  const [name, setName] = useState("")
  const [gitUrl, setGitUrl] = useState("")
  const [platform, setPlatform] = useState("gitea")
  const [apiBaseUrl, setApiBaseUrl] = useState("")
  const [defaultBranch, setDefaultBranch] = useState("")
  const [authType, setAuthType] = useState("https")
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [sshKey, setSshKey] = useState("")
  const [preparing, setPreparing] = useState(false)
  const [createdId, setCreatedId] = useState<number | null>(null)

  // 第 2 步：审核与 Webhook
  const [llmConfigId, setLlmConfigId] = useState(project?.llmConfigId ? String(project.llmConfigId) : "")
  const [status, setStatus] = useState(project?.status ?? "active")
  const [hookRegistered, setHookRegistered] = useState<boolean | null>(null)
  const [hookCallbackUrl, setHookCallbackUrl] = useState("")
  const [hookLoading, setHookLoading] = useState(false)

  // 第 3 步：通知渠道
  const [dingtalkUrl, setDingtalkUrl] = useState(notify?.dingtalkUrl ?? "")
  const [dingtalkSecret, setDingtalkSecret] = useState("")
  const [feishuUrl, setFeishuUrl] = useState(notify?.feishuUrl ?? "")
  const [feishuSecret, setFeishuSecret] = useState("")

  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [confirmDone, setConfirmDone] = useState(false)

  const isCreate = mode === "create"
  const projectId = isCreate ? createdId : project?.id
  const page1Locked = !isCreate || !!createdId

  async function loadWebhook(id: number) {
    setHookLoading(true)
    try {
      const res = await fetch(`/api/projects/${id}/webhook`)
      if (res.ok) {
        const data = await res.json()
        setHookRegistered(!!data.registered)
        setHookCallbackUrl(data.callbackUrl ?? "")
      }
    } catch {
      // 忽略，展示为未知状态
    } finally {
      setHookLoading(false)
    }
  }

  function handleOpenChange(next: boolean) {
    if (next) {
      setStep(1)
      setError(null)
      setConfirmDone(false)
      if (isCreate) {
        setName("")
        setGitUrl("")
        setPlatform("gitea")
        setApiBaseUrl("")
        setDefaultBranch("")
        setAuthType("https")
        setUsername("")
        setPassword("")
        setSshKey("")
        setCreatedId(null)
        setLlmConfigId("")
      } else {
        setLlmConfigId(project?.llmConfigId ? String(project.llmConfigId) : "")
        setStatus(project?.status ?? "active")
        void loadWebhook(project!.id)
      }
      setDingtalkUrl(notify?.dingtalkUrl ?? "")
      setDingtalkSecret("")
      setFeishuUrl(notify?.feishuUrl ?? "")
      setFeishuSecret("")
      setOpen(true)
      return
    }
    // 创建中途关闭：回滚尚未确认的临时项目（含注销 webhook）
    if (isCreate && createdId && !confirmDone) {
      const id = createdId
      setCreatedId(null)
      void fetch(`/api/projects/${id}`, { method: "DELETE" }).then((res) => {
        if (res.ok) {
          toast.info("已取消创建，临时项目已删除")
          router.refresh()
        }
      })
    }
    setOpen(false)
  }

  async function prepare() {
    if (!name.trim()) return setError("请填写项目名称")
    if (!gitUrl.trim()) return setError("请填写 Git 仓库地址")
    if (authType === "https" && !password) return setError("HTTPS 认证需要填写密码或 token")
    if (authType === "ssh" && !sshKey.trim()) return setError("SSH 认证需要填写私钥")
    setPreparing(true)
    setError(null)
    try {
      const res = await fetch("/api/projects/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          gitUrl: gitUrl.trim(),
          authType,
          username: username || null,
          password: password || null,
          sshKey: sshKey || null,
          platform,
          apiBaseUrl: apiBaseUrl || null,
          defaultBranch: defaultBranch || null,
        }),
      })
      const data = await res.json()
      if (!res.ok) {
        setError(data.message ?? data.error ?? "连接失败")
        return
      }
      setCreatedId(data.projectId)
      if (data.webhookWarning) {
        toast.warning("项目已创建，但 webhook 注册失败", { description: data.webhookWarning })
      } else {
        toast.success("连接成功，项目已创建并注册 webhook")
      }
      router.refresh()
      void loadWebhook(data.projectId)
      setStep(2)
    } finally {
      setPreparing(false)
    }
  }

  async function hookAction(action: "register" | "unregister") {
    if (!projectId) return
    setHookLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/projects/${projectId}/webhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      })
      const data = await res.json()
      if (res.ok && data.ok !== false) {
        toast.success(action === "register" ? "webhook 已注册" : "webhook 已注销")
        router.refresh()
      } else {
        toast.error("webhook 操作失败", { description: data.message ?? data.error })
      }
    } finally {
      setHookLoading(false)
    }
    await loadWebhook(projectId)
  }

  async function copyCallback() {
    try {
      await navigator.clipboard.writeText(hookCallbackUrl)
      toast.success("回调地址已复制")
    } catch {
      toast.error("复制失败，请手动选择复制")
    }
  }

  function hasNotifyInput(): boolean {
    return !!(dingtalkUrl || dingtalkSecret || feishuUrl || feishuSecret)
  }

  async function saveNotify(id: number): Promise<boolean> {
    if (!hasNotifyInput()) return true
    const res = await fetch(`/api/projects/${id}/notify-channel`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        dingtalkWebhookUrl: dingtalkUrl || null,
        dingtalkSecret: dingtalkSecret || undefined,
        feishuWebhookUrl: feishuUrl || null,
        feishuSecret: feishuSecret || undefined,
      }),
    })
    if (!res.ok) {
      const data = await res.json()
      setError(data.error ?? "通知渠道保存失败")
      return false
    }
    return true
  }

  async function confirm() {
    if (!projectId) return
    setConfirming(true)
    setError(null)
    try {
      if (isCreate) {
        const patch = await fetch(`/api/projects/${projectId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ llmConfigId: llmConfigId ? Number(llmConfigId) : null }),
        })
        if (!patch.ok) {
          const data = await patch.json()
          setError(data.error ?? "保存审核配置失败")
          return
        }
        const cloneRes = await fetch(`/api/projects/${projectId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "clone" }),
        })
        const cloneData = await cloneRes.json()
        if (!cloneRes.ok || cloneData.ok === false) {
          setError(`克隆失败: ${cloneData.message ?? cloneData.error ?? "未知错误"}（项目已创建，可稍后在列表中重试同步）`)
          return
        }
        if (!(await saveNotify(projectId))) return
        setConfirmDone(true)
        toast.success("项目创建完成")
      } else {
        const patch = await fetch(`/api/projects/${projectId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            llmConfigId: llmConfigId ? Number(llmConfigId) : null,
            status,
          }),
        })
        if (!patch.ok) {
          const data = await patch.json()
          setError(data.error ?? "保存失败")
          return
        }
        if (!(await saveNotify(projectId))) return
        setConfirmDone(true)
        toast.success("项目已保存")
      }
      setOpen(false)
      router.refresh()
    } finally {
      setConfirming(false)
    }
  }

  const readonly = !isCreate

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{isCreate ? "添加项目" : `编辑项目 - ${project?.name}`}</DialogTitle>
          <DialogDescription>
            {isCreate
              ? "第 1 步测试连接通过后即创建项目，克隆在最后确认时执行"
              : "仓库与认证创建后锁定；LLM、Webhook、通知渠道可调整"}
          </DialogDescription>
        </DialogHeader>
        <StepIndicator current={step} />

        {step === 1 && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label htmlFor="pd-name">项目名称</Label>
                <Input
                  id="pd-name"
                  value={isCreate ? name : (project?.name ?? "")}
                  onChange={(e) => setName(e.target.value)}
                  disabled={page1Locked}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="pd-branch">默认分支</Label>
                <Input
                  id="pd-branch"
                  placeholder="main"
                  value={defaultBranch}
                  onChange={(e) => setDefaultBranch(e.target.value)}
                  disabled={page1Locked}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="pd-url">Git 仓库地址</Label>
              <Input
                id="pd-url"
                placeholder="https://host/owner/repo.git 或 git@host:owner/repo.git"
                value={isCreate ? gitUrl : (project?.gitUrl ?? "")}
                onChange={(e) => setGitUrl(e.target.value)}
                disabled={page1Locked}
                className="font-mono text-xs"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>平台</Label>
                <select
                  value={isCreate ? platform : (project?.platform ?? "gitea")}
                  onChange={(e) => setPlatform(e.target.value)}
                  disabled={page1Locked}
                  className={selectClass}
                >
                  <option value="gitea">gitea</option>
                  <option value="gitlab">gitlab</option>
                  <option value="github">github</option>
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="pd-api">平台 API 地址（注册 webhook 用）</Label>
                <Input
                  id="pd-api"
                  placeholder="例如 http://localhost:3033"
                  value={isCreate ? apiBaseUrl : (project?.apiBaseUrl ?? "")}
                  onChange={(e) => setApiBaseUrl(e.target.value)}
                  disabled={page1Locked}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label>认证方式</Label>
              <div
                className="inline-flex rounded-md border p-0.5"
                role="group"
                aria-label="认证方式"
              >
                {(["https", "ssh"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    disabled={page1Locked}
                    onClick={() => setAuthType(t)}
                    className={cn(
                      "rounded px-3 py-1 text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                      (isCreate ? authType : project?.authType) === t
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t === "https" ? "HTTPS" : "SSH 私钥"}
                  </button>
                ))}
              </div>
            </div>
            {isCreate ? (
              authType === "https" ? (
                <>
                  <div className="space-y-2">
                    <Label htmlFor="pd-user">用户名（可选）</Label>
                    <Input
                      id="pd-user"
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      autoComplete="off"
                      disabled={page1Locked}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="pd-pass">密码 / Access Token</Label>
                    <Input
                      id="pd-pass"
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="new-password"
                      disabled={page1Locked}
                    />
                  </div>
                </>
              ) : (
                <div className="space-y-2">
                  <Label htmlFor="pd-key">SSH 私钥</Label>
                  <Textarea
                    id="pd-key"
                    rows={4}
                    placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                    value={sshKey}
                    onChange={(e) => setSshKey(e.target.value)}
                    className="font-mono text-xs"
                    disabled={page1Locked}
                  />
                </div>
              )
            ) : (
              <p className="rounded-md bg-muted p-3 text-xs text-muted-foreground">
                认证凭据已加密保存，此页信息创建后不可修改；如需更换仓库地址或凭据，请删除项目后重新添加。
              </p>
            )}
            {isCreate && createdId && (
              <p className="rounded-md bg-muted p-3 text-xs text-muted-foreground">
                ✓ 项目已创建（#{createdId}），可进入下一步
              </p>
            )}
            <DialogFooter>
              {isCreate && !createdId && (
                <Button onClick={prepare} disabled={preparing}>
                  {preparing ? "测试连接并创建中…" : "测试连接并创建"}
                </Button>
              )}
              {((isCreate && createdId) || readonly) && (
                <Button variant="outline" onClick={() => setStep(2)}>
                  下一步
                </Button>
              )}
            </DialogFooter>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-4">
            <div className={isCreate ? "space-y-2" : "grid grid-cols-2 gap-3"}>
              <div className="space-y-2">
                <Label>审核用 LLM</Label>
                <select
                  value={llmConfigId}
                  onChange={(e) => setLlmConfigId(e.target.value)}
                  className={selectClass}
                >
                  <option value="">（未配置）</option>
                  {llmOptions.map((l) => (
                    <option key={l.id} value={String(l.id)}>
                      {l.name}（{l.modelName}）
                    </option>
                  ))}
                </select>
              </div>
              {!isCreate && (
                <div className="flex items-center justify-between rounded-md border p-3">
                  <div className="space-y-0.5">
                    <Label htmlFor="pd-status">启用状态</Label>
                    <p className="text-xs text-muted-foreground">
                      {status === "active" ? "已启用，自动审核生效" : "已停用，不再自动审核"}
                    </p>
                  </div>
                  <Switch
                    id="pd-status"
                    checked={status === "active"}
                    onCheckedChange={(v) => setStatus(v ? "active" : "disabled")}
                  />
                </div>
              )}
            </div>
            <div className="space-y-3 rounded-md border p-3">
              <p className="text-xs font-medium text-muted-foreground">Webhook 管理</p>
              <div className="space-y-2">
                <Label htmlFor="pd-hook-url">回调地址（含真实 secret，仅管理员可见）</Label>
                <div className="flex items-center gap-2">
                  <Input
                    id="pd-hook-url"
                    value={hookCallbackUrl}
                    readOnly
                    className="font-mono text-xs"
                    placeholder={hookRegistered === null ? "加载中…" : "（未生成 secret）"}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!hookCallbackUrl}
                    onClick={copyCallback}
                  >
                    复制
                  </Button>
                </div>
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">注册状态</span>
                  {hookRegistered === null ? (
                    <Badge variant="outline">未知</Badge>
                  ) : hookRegistered ? (
                    <Badge variant="default">已注册</Badge>
                  ) : (
                    <Badge variant="secondary">未注册</Badge>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={hookLoading}
                    onClick={() => hookAction("register")}
                  >
                    重注册
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={hookLoading || !hookRegistered}
                    onClick={() => hookAction("unregister")}
                  >
                    注销
                  </Button>
                </div>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setStep(1)}>
                上一步
              </Button>
              <Button onClick={() => setStep(3)}>下一步</Button>
            </DialogFooter>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="pd-ding-url">钉钉机器人 Webhook</Label>
              <Input
                id="pd-ding-url"
                placeholder="https://oapi.dingtalk.com/robot/send?access_token=..."
                value={dingtalkUrl}
                onChange={(e) => setDingtalkUrl(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pd-ding-secret">
                钉钉加签密钥{notify?.hasDingtalkSecret ? "（已配置，留空保持不变）" : "（可选）"}
              </Label>
              <Input
                id="pd-ding-secret"
                type="password"
                value={dingtalkSecret}
                onChange={(e) => setDingtalkSecret(e.target.value)}
                autoComplete="new-password"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pd-fs-url">飞书机器人 Webhook</Label>
              <Input
                id="pd-fs-url"
                placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..."
                value={feishuUrl}
                onChange={(e) => setFeishuUrl(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pd-fs-secret">
                飞书加签密钥{notify?.hasFeishuSecret ? "（已配置，留空保持不变）" : "（可选）"}
              </Label>
              <Input
                id="pd-fs-secret"
                type="password"
                value={feishuSecret}
                onChange={(e) => setFeishuSecret(e.target.value)}
                autoComplete="new-password"
              />
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setStep(2)} disabled={confirming}>
                上一步
              </Button>
              <Button onClick={confirm} disabled={confirming}>
                {confirming
                  ? isCreate
                    ? "创建并克隆中…（请勿关闭）"
                    : "保存中…"
                  : isCreate
                    ? "确认（克隆仓库）"
                    : "确认保存"}
              </Button>
            </DialogFooter>
          </div>
        )}

        {error && <p className="text-sm text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  )
}
