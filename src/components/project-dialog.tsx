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
import {
  NotifyConfigMultiSelect,
  type NotifyConfigOption,
} from "@/components/notify-config-multi-select"
type LlmOption = { id: number; name: string; modelName: string }

/** 可选的 Git 连接（供项目弹窗下拉） */
export type GitConnectionOption = {
  id: number
  name: string
  platform: string
  apiBaseUrl: string
  enabled: boolean
}

export type ProjectDialogProject = {
  id: number
  name: string
  gitUrl: string
  platform: string
  apiBaseUrl: string | null
  defaultBranch: string | null
  gitConnectionId: number | null
  connectionName: string | null
  connectionEnabled: boolean | null
  llmConfigId: number | null
  status: string
  codeReviewEnabled: boolean
  scheduleEnabled: boolean
  scheduleCron: string | null
  scheduleBranch: string | null
  reviewPrompt: string | null
  localPath: string | null
}

const selectClass = "h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"

const STEPS = ["仓库与连接", "审核与 Webhook", "定时审核"]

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

/**
 * URL 的 host（含端口），用于「仓库地址 → 连接」匹配。
 *
 * 与服务端 git-connections.ts 的 hostOf 同口径：剥掉 userinfo，端口参与比较。
 * 在浏览器里跑，所以不能用 node:url——但 URL 是 web 标准，两端行为一致。
 */
function hostOf(url: string): string | null {
  try {
    return new URL(url).host.toLowerCase()
  } catch {
    return null
  }
}

/** host 与仓库地址匹配的连接 id 列表（0 个或多个时不应自动选择） */
function matchingConnectionIds(
  gitUrl: string,
  connections: GitConnectionOption[],
): number[] {
  const host = hostOf(gitUrl)
  if (!host) return []
  return connections.filter((c) => hostOf(c.apiBaseUrl) === host).map((c) => c.id)
}

export function ProjectDialog({
  mode,
  llmOptions,
  notifyOptions,
  notifyConfigIds,
  connections,
  project,
  trigger,
}: {
  mode: "create" | "edit"
  llmOptions: LlmOption[]
  notifyOptions?: NotifyConfigOption[]
  notifyConfigIds?: number[]
  connections?: GitConnectionOption[]
  project?: ProjectDialogProject
  trigger: React.ReactNode
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [step, setStep] = useState(1)

  // 第 1 步：仓库与连接
  const [name, setName] = useState("")
  const [gitUrl, setGitUrl] = useState("")
  const [connectionId, setConnectionId] = useState("")
  /**
   * 用户是否手动选过连接。
   *
   * 手动选过之后，本次弹窗内不再按 URL 自动切换——用户的显式选择优先于
   * 自动推断。这避免了「我刚选了 A，输入 URL 又被悄悄改成 B」。
   */
  const [connectionTouched, setConnectionTouched] = useState(false)
  const [defaultBranch, setDefaultBranch] = useState("")
  const [preparing, setPreparing] = useState(false)
  const [createdId, setCreatedId] = useState<number | null>(null)

  // 第 2 步：审核与 Webhook
  const [llmConfigId, setLlmConfigId] = useState(project?.llmConfigId ? String(project.llmConfigId) : "")
  const [status, setStatus] = useState(project?.status ?? "active")
  const [hookRegistered, setHookRegistered] = useState<boolean | null>(null)
  const [hookCallbackUrl, setHookCallbackUrl] = useState("")
  const [hookLoading, setHookLoading] = useState(false)

  // 通知配置多选（空数组 = 不通知）
  const [selectedNotifyIds, setSelectedNotifyIds] = useState<number[]>(notifyConfigIds ?? [])
  // 第 3 步：定时审核与自定义提示词
  const [scheduleEnabled, setScheduleEnabled] = useState(project?.scheduleEnabled ?? false)
  const [scheduleCron, setScheduleCron] = useState(project?.scheduleCron ?? "")
  const [scheduleBranch, setScheduleBranch] = useState(project?.scheduleBranch ?? "")
  const [reviewPrompt, setReviewPrompt] = useState(project?.reviewPrompt ?? "")

  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [confirmDone, setConfirmDone] = useState(false)

  const isCreate = mode === "create"
  const projectId = isCreate ? createdId : project?.id
  const page1Locked = !isCreate || !!createdId
  const connectionList = connections ?? []
  const selectedConnection = connectionList.find((c) => String(c.id) === connectionId) ?? null

  /**
   * 仓库地址变化时按 host 自动切换连接。
   *
   * 规则（已确认）：
   * - 只有**唯一**命中且与当前选择不同时才自动切，并给出提示
   * - 命中 0 个或多个 → 不动（让用户自己选）
   * - 用户手动选过 → 不再自动切
   * - 编辑模式（已创建的项目）→ 不自动切
   */
  function applyAutoMatch(url: string) {
    if (!isCreate || connectionTouched || page1Locked) return
    const cands = matchingConnectionIds(url, connectionList)
    if (cands.length !== 1) return
    const next = String(cands[0])
    if (next === connectionId) return
    setConnectionId(next)
    const name = connectionList.find((c) => String(c.id) === next)?.name
    toast.info(`已按仓库地址自动选择连接${name ? `：${name}` : ""}`)
  }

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
        setConnectionId("")
        setConnectionTouched(false)
        setDefaultBranch("")
        setCreatedId(null)
        setLlmConfigId("")
        setSelectedNotifyIds([])
        setScheduleEnabled(false)
        setScheduleCron("")
        setScheduleBranch("")
        setReviewPrompt("")
      } else {
        setDefaultBranch(project?.defaultBranch ?? "")
        setLlmConfigId(project?.llmConfigId ? String(project.llmConfigId) : "")
        setStatus(project?.status ?? "active")
        setSelectedNotifyIds(notifyConfigIds ?? [])
        setScheduleEnabled(project?.scheduleEnabled ?? false)
        setScheduleCron(project?.scheduleCron ?? "")
        setScheduleBranch(project?.scheduleBranch ?? "")
        setReviewPrompt(project?.reviewPrompt ?? "")
        void loadWebhook(project!.id)
      }
      setOpen(true)
      return
    }
    // 创建中途关闭：回滚尚未确认的临时项目（含注销 webhook）
    if (isCreate && createdId && !confirmDone) {
      const id = createdId
      setCreatedId(null)
      // 取消创建 → 彻底物理删除临时项目（不留归档行）。
      // purge=1 会连同审核记录与报告文件一并删除。
      void fetch(`/api/projects/${id}?purge=1`, { method: "DELETE" }).then((res) => {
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
    if (!connectionId) return setError("请选择 Git 连接")
    const conn = connectionList.find((c) => String(c.id) === connectionId)
    if (conn && !conn.enabled) return setError(`Git 连接「${conn.name}」已停用`)
    setPreparing(true)
    setError(null)
    try {
      const res = await fetch("/api/projects/prepare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          gitUrl: gitUrl.trim(),
          gitConnectionId: Number(connectionId),
          defaultBranch: defaultBranch.trim() || null,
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

  async function confirm() {
    if (!projectId) return
    if (scheduleEnabled && !scheduleCron.trim()) {
      return setError("启用定时审核时必须填写 cron 表达式")
    }
    if (scheduleEnabled && !scheduleBranch.trim()) {
      return setError("启用定时审核时必须指定审核分支")
    }
    setConfirming(true)
    setError(null)
    try {
      const patchPayload = {
        defaultBranch: defaultBranch.trim() || null,
        llmConfigId: llmConfigId ? Number(llmConfigId) : null,
        notifyConfigIds: selectedNotifyIds,
        status,
        scheduleEnabled,
        scheduleCron: scheduleCron.trim() || null,
        scheduleBranch: scheduleBranch.trim() || null,
        reviewPrompt: reviewPrompt.trim() ? reviewPrompt : null,
      }
      const readJson = async (res: Response): Promise<Record<string, unknown> | null> => {
        try {
          const data: unknown = await res.json()
          if (data === null || typeof data !== "object" || Array.isArray(data)) return null
          return data as Record<string, unknown>
        } catch {
          return null
        }
      }
      if (isCreate) {
        const patch = await fetch(`/api/projects/${projectId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patchPayload),
        })
        const data = await readJson(patch)
        if (!patch.ok) {
          const err = data && typeof data.error === "string" ? data.error : "保存审核配置失败"
          setError(err)
          return
        }
        if (!data) {
          setError("保存响应异常，请稍后重试")
          return
        }
        const patchWarning =
          typeof data.scheduleWarning === "string" && data.scheduleWarning
            ? data.scheduleWarning
            : null
        const cloneRes = await fetch(`/api/projects/${projectId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "clone" }),
        })
        const cloneData = await readJson(cloneRes)
        if (!cloneRes.ok || !cloneData || cloneData.ok !== true) {
          let detail = "未知错误"
          if (cloneData) {
            if (typeof cloneData.message === "string") detail = cloneData.message
            else if (typeof cloneData.error === "string") detail = cloneData.error
          }
          setError(`克隆失败: ${detail}（项目已创建，可稍后在列表中重试同步）`)
          return
        }
        setConfirmDone(true)
        const cloneWarning =
          typeof cloneData.scheduleWarning === "string" && cloneData.scheduleWarning
            ? cloneData.scheduleWarning
            : null
        const warning = Object.hasOwn(cloneData, "scheduleWarning") ? cloneWarning : patchWarning
        if (warning) {
          toast.warning("项目已创建，但定时任务同步失败", { description: warning })
        } else {
          toast.success("项目创建完成")
        }
      } else {
        const patch = await fetch(`/api/projects/${projectId}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patchPayload),
        })
        const data = await readJson(patch)
        if (!patch.ok) {
          const err = data && typeof data.error === "string" ? data.error : "保存失败"
          setError(err)
          return
        }
        if (!data) {
          setError("保存响应异常，请稍后重试")
          return
        }
        setConfirmDone(true)
        if (typeof data.scheduleWarning === "string" && data.scheduleWarning) {
          toast.warning("项目已保存，但定时任务同步失败", { description: data.scheduleWarning })
        } else {
          toast.success("项目已保存")
        }
      }
      setOpen(false)
      router.refresh()
    } catch {
      setError(
        isCreate
          ? "网络异常：项目可能已创建，请保持弹窗并在网络恢复后重试确认"
          : "网络异常，请稍后重试",
      )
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
              : "仓库地址与连接创建后锁定；默认分支、LLM、Webhook、通知配置、定时审核可调整"}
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
                  disabled={isCreate && !!createdId}
                />
                <p className="text-xs text-muted-foreground">
                  {isCreate
                    ? "可选；用于首推与定时审核的范围基准计算，留空自动选择。"
                    : "用于首推与定时审核的范围基准计算；留空自动选择。"}
                </p>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="pd-url">Git 仓库地址</Label>
              <Input
                id="pd-url"
                placeholder="https://host/owner/repo.git"
                value={isCreate ? gitUrl : (project?.gitUrl ?? "")}
                onChange={(e) => {
                  const v = e.target.value
                  setGitUrl(v)
                  applyAutoMatch(v)
                }}
                disabled={page1Locked}
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="pd-conn">Git 连接</Label>
              <select
                id="pd-conn"
                value={isCreate ? connectionId : (project?.gitConnectionId ? String(project.gitConnectionId) : "")}
                onChange={(e) => {
                  setConnectionId(e.target.value)
                  setConnectionTouched(true)
                }}
                disabled={page1Locked}
                className={selectClass}
              >
                <option value="">（请选择）</option>
                {connectionList.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name}
                    {c.enabled ? "" : "（已停用）"}
                  </option>
                ))}
              </select>
              {isCreate ? (
                <p className="text-xs text-muted-foreground">
                  登录信息由连接提供，无需重复填写。填写仓库地址时会按 host 自动匹配唯一连接。
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  连接与仓库地址创建后锁定；如需更换，请删除项目后重新添加。
                </p>
              )}
              {isCreate && connectionId && selectedConnection && !selectedConnection.enabled && (
                <p className="text-xs text-destructive">
                  该连接已停用，无法用于新项目。请先在「Git 连接」页面启用。
                </p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <Label>平台</Label>
                <div className="rounded-md border p-2 text-sm text-muted-foreground">
                  {isCreate ? (selectedConnection?.platform ?? "-") : (project?.platform ?? "-")}
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="pd-api">平台 API 地址</Label>
                <div
                  id="pd-api"
                  className="truncate rounded-md border p-2 font-mono text-xs text-muted-foreground"
                  title={isCreate ? (selectedConnection?.apiBaseUrl ?? "") : (project?.apiBaseUrl ?? "")}
                >
                  {isCreate ? (selectedConnection?.apiBaseUrl ?? "-") : (project?.apiBaseUrl ?? "-")}
                </div>
              </div>
            </div>
            {!isCreate && project?.connectionEnabled === false && (
              <p className="rounded-md bg-destructive/10 p-3 text-xs text-destructive">
                该项目引用的 Git 连接已停用，新审核任务将无法执行。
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
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>审核用 LLM</Label>
              <select
                value={llmConfigId}
                onChange={(e) => setLlmConfigId(e.target.value)}
                className={selectClass}
              >
                <option value="">（未配置）</option>
                {llmOptions.map((o) => (
                  <option key={o.id} value={String(o.id)}>
                    {o.name}（{o.modelName}）
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label>审核结果通知</Label>
              <NotifyConfigMultiSelect
                idPrefix="pd-notify"
                options={notifyOptions ?? []}
                value={selectedNotifyIds}
                onChange={setSelectedNotifyIds}
              />
              <p className="text-xs text-muted-foreground">
                可多选；全部不勾选表示不推送通知。通知配置在「通知配置」页面维护。
              </p>
            </div>
            <div className="flex h-9 items-center justify-between">
              <Label htmlFor="pd-status">接收 Webhook 推送</Label>
              <Switch
                id="pd-status"
                checked={status === "active"}
                onCheckedChange={(v) => setStatus(v ? "active" : "disabled")}
              />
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
          <div className="space-y-3">
            <div className="flex h-9 items-center justify-between">
              <Label htmlFor="pd-schedule-enabled">启用定时审核</Label>
              <Switch
                id="pd-schedule-enabled"
                checked={scheduleEnabled}
                onCheckedChange={setScheduleEnabled}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="pd-schedule-cron">Cron 表达式</Label>
                <Input
                  id="pd-schedule-cron"
                  value={scheduleCron}
                  onChange={(e) => setScheduleCron(e.target.value)}
                  maxLength={120}
                  placeholder="0 2 * * *"
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="pd-schedule-branch">审核分支名称</Label>
                <Input
                  id="pd-schedule-branch"
                  value={scheduleBranch}
                  onChange={(e) => setScheduleBranch(e.target.value)}
                  maxLength={128}
                  placeholder="main"
                  className="font-mono text-xs"
                />
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Cron 使用服务器本地时区（如每天 02:00 为 <code>0 2 * * *</code>）；未启用时已填写的配置会保留。
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="pd-review-prompt">自定义提示词</Label>
              <Textarea
                id="pd-review-prompt"
                rows={5}
                maxLength={4000}
                value={reviewPrompt}
                onChange={(e) => setReviewPrompt(e.target.value)}
                placeholder="例如：重点关注并发安全、错误处理与接口兼容性……"
              />
              <p className="text-xs text-muted-foreground">
                附加在 OCR 审核上下文基础上，对该项目的所有审核生效；留空表示不附加。
                <span className="ml-2 font-mono">{reviewPrompt.length}/4000</span>
              </p>
            </div>
            {!isCreate && scheduleEnabled && project?.localPath === null && (
              <p className="rounded-md bg-destructive/10 p-3 text-xs text-destructive">
                项目尚未克隆，克隆完成前定时审核不会执行。
              </p>
            )}
            {!isCreate && scheduleEnabled && project?.codeReviewEnabled === false && (
              <p className="rounded-md bg-destructive/10 p-3 text-xs text-destructive">
                当前项目「自动审核」已关闭，定时审核处于暂停状态；请到项目列表开启自动审核后定时任务才会执行。
              </p>
            )}
            <p className="rounded-md bg-muted p-3 text-xs text-muted-foreground">
              定时审核同时受项目列表「自动审核」开关约束；「接收 Webhook 推送」关闭不影响定时审核。
              关闭定时审核后定时任务停止，已排队未执行的定时审核会被跳过。
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={() => setStep(2)}>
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
