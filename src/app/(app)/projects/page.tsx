import Link from "next/link"
import { redirect } from "next/navigation"
import { asc, eq, isNotNull, isNull, sql } from "drizzle-orm"
import { getDb } from "@/db"
import { gitConnections, llmConfigs, notificationConfigs, projectNotifyConfigs, projects } from "@/db/schema"
import { getSessionUser } from "@/lib/auth"
import { parsePagingParams } from "@/lib/paging"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { ProjectDialog } from "@/components/project-dialog"
import { ManualReviewButton } from "@/components/manual-review-button"
import { ProjectRowMenu } from "@/components/project-row-menu"
import { ToggleProjectReviewButton } from "@/components/toggle-project-review-button"
import { RestoreProjectDialog } from "@/components/restore-project-dialog"
import { Pagination } from "@/components/pagination"
import { cn } from "@/lib/utils"
import { Clock } from "lucide-react"

type ScheduleBadgeState = {
  variant: "default" | "outline"
  label: string
  note: string
}

function getScheduleBadgeState(p: {
  deletedAt: string | null
  scheduleEnabled: boolean
  codeReviewEnabled: boolean
  localPath: string | null
}): ScheduleBadgeState | null {
  if (p.deletedAt || !p.scheduleEnabled) return null
  if (!p.localPath) return { variant: "outline", label: "定时审核（未就绪）", note: "项目尚未克隆" }
  if (!p.codeReviewEnabled) {
    return { variant: "outline", label: "定时审核（已暂停）", note: "自动审核已关闭，定时任务暂停" }
  }
  return { variant: "default", label: "定时审核", note: "" }
}

export const dynamic = "force-dynamic"

export default async function ProjectsPage(props: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  const me = await getSessionUser()
  if (!me) redirect("/login")

  const sp = await props.searchParams
  const paging = parsePagingParams(sp)

  const db = getDb()
  // 「已删除」Tab：列出归档项目（deleted_at 非空）
  const showDeleted = sp.tab === "deleted"
  const total = showDeleted
    ? (db
        .select({ c: sql<number>`count(*)` })
        .from(projects)
        .where(isNotNull(projects.deletedAt))
        .get()?.c ?? 0)
    : (db
        .select({ c: sql<number>`count(*)` })
        .from(projects)
        .where(isNull(projects.deletedAt))
        .get()?.c ?? 0)
  const totalPages = Math.max(1, Math.ceil(total / paging.pageSize))
  const page = Math.min(paging.page, totalPages)
  const rows = db
    .select({
      id: projects.id,
      name: projects.name,
      slug: projects.slug,
      gitUrl: projects.gitUrl,
      platform: projects.platform,
      apiBaseUrl: projects.apiBaseUrl,
      defaultBranch: projects.defaultBranch,
      gitConnectionId: projects.gitConnectionId,
      archivedConnectionName: projects.archivedConnectionName,
      status: projects.status,
      codeReviewEnabled: projects.codeReviewEnabled,
      scheduleEnabled: projects.scheduleEnabled,
      scheduleCron: projects.scheduleCron,
      scheduleBranch: projects.scheduleBranch,
      reviewPrompt: projects.reviewPrompt,
      localPath: projects.localPath,
      llmConfigId: projects.llmConfigId,
      webhookPlatformId: projects.webhookPlatformId,
      deletedAt: projects.deletedAt,
    })
    .from(projects)
    .where(showDeleted ? isNotNull(projects.deletedAt) : isNull(projects.deletedAt))
    .orderBy(asc(projects.id))
    .limit(paging.pageSize)
    .offset((page - 1) * paging.pageSize)
    .all()
  // Git 连接：下拉选项 + 列表里展示连接名与停用状态
  const connectionRows = db
    .select({
      id: gitConnections.id,
      name: gitConnections.name,
      platform: gitConnections.platform,
      apiBaseUrl: gitConnections.apiBaseUrl,
      enabled: gitConnections.enabled,
    })
    .from(gitConnections)
    .orderBy(asc(gitConnections.id))
    .all()
  const connectionMap = new Map(connectionRows.map((c) => [c.id, c]))

  const channelRows = db
    .select({
      projectId: projectNotifyConfigs.projectId,
      configId: projectNotifyConfigs.configId,
      name: notificationConfigs.name,
    })
    .from(projectNotifyConfigs)
    .innerJoin(notificationConfigs, eq(projectNotifyConfigs.configId, notificationConfigs.id))
    .all()
  const channelMap = new Map<number, string[]>()
  for (const c of channelRows) {
    const list = channelMap.get(c.projectId) ?? []
    list.push(c.name)
    channelMap.set(c.projectId, list)
  }

  const isAdmin = me.role === "admin"
  const llmOptions = isAdmin
    ? db
        .select({ id: llmConfigs.id, name: llmConfigs.name, modelName: llmConfigs.modelName })
        .from(llmConfigs)
        .where(eq(llmConfigs.enabled, true))
        .orderBy(asc(llmConfigs.id))
        .all()
    : []
  const llmName = new Map(llmOptions.map((l) => [l.id, l.name]))
  const allLlm = db
    .select({ id: llmConfigs.id, name: llmConfigs.name })
    .from(llmConfigs)
    .all()
  for (const p of rows) {
    if (p.llmConfigId && !llmName.has(p.llmConfigId)) {
      const found = allLlm.find((l) => l.id === p.llmConfigId)
      if (found) llmName.set(found.id, found.name)
    }
  }

  // 通知配置多选选项（含已停用的，便于编辑时保留既有绑定）
  const notifyOptions = isAdmin
    ? db
        .select({
          id: notificationConfigs.id,
          name: notificationConfigs.name,
          platform: notificationConfigs.platform,
          enabled: notificationConfigs.enabled,
        })
        .from(notificationConfigs)
        .orderBy(asc(notificationConfigs.id))
        .all()
    : []
  // 各项目已绑定的通知配置 id
  const notifyIdsByProject = new Map<number, number[]>()
  for (const c of channelRows) {
    const list = notifyIdsByProject.get(c.projectId) ?? []
    list.push(c.configId)
    notifyIdsByProject.set(c.projectId, list)
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">项目管理</h1>
        {isAdmin && !showDeleted && (
          <ProjectDialog
            mode="create"
            llmOptions={llmOptions}
            notifyOptions={notifyOptions}
            connections={connectionRows}
            trigger={<Button>添加项目</Button>}
          />
        )}
      </div>
      <div className="flex items-center gap-2 border-b">
        <Link
          href="/projects"
          className={cn(
            "px-3 py-1.5 text-sm",
            showDeleted ? "text-muted-foreground" : "border-b-2 border-primary font-medium",
          )}
        >
          项目
        </Link>
        <Link
          href="/projects?tab=deleted"
          className={cn(
            "px-3 py-1.5 text-sm",
            showDeleted ? "border-b-2 border-primary font-medium" : "text-muted-foreground",
          )}
        >
          已删除
        </Link>
      </div>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>ID</TableHead>
              <TableHead>名称</TableHead>
              <TableHead>仓库地址</TableHead>
              <TableHead>平台</TableHead>
              <TableHead>连接</TableHead>
              <TableHead>LLM</TableHead>
              <TableHead>通知</TableHead>
              <TableHead>状态</TableHead>
              {isAdmin && <TableHead className="text-right">操作</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={isAdmin ? 9 : 8} className="text-center text-muted-foreground">
                  暂无项目
                </TableCell>
              </TableRow>
            )}
            {rows.map((p) => {
              const conn = p.gitConnectionId ? connectionMap.get(p.gitConnectionId) : undefined
              const scheduleBadge = getScheduleBadgeState(p)
              return (
              <TableRow key={p.id}>
                <TableCell>{p.id}</TableCell>
                <TableCell className="font-medium">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span>{p.name}</span>
                    {scheduleBadge && (
                      <Badge
                        variant={scheduleBadge.variant}
                        className="gap-1"
                        title={`定时审核：${p.scheduleCron ?? "-"}（${p.scheduleBranch ?? "-"}）${
                          scheduleBadge.note ? `；${scheduleBadge.note}` : ""
                        }`}
                      >
                        <Clock className="size-3" />
                        {scheduleBadge.label}
                      </Badge>
                    )}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {p.slug}
                    {!p.deletedAt && p.scheduleEnabled && p.scheduleCron && p.scheduleBranch && (
                      <span className="ml-2 font-mono">{p.scheduleCron} · {p.scheduleBranch}</span>
                    )}
                  </div>
                </TableCell>
                <TableCell className="max-w-xs truncate font-mono text-xs" title={p.gitUrl}>
                  {p.gitUrl}
                </TableCell>
                <TableCell>{p.platform}</TableCell>
                <TableCell>
                  {conn ? (
                    <span className="inline-flex items-center gap-1">
                      {conn.name}
                      {!conn.enabled && (
                        <Badge variant="destructive">连接已停用</Badge>
                      )}
                    </span>
                  ) : (
                    "-"
                  )}
                </TableCell>
                <TableCell>{p.llmConfigId ? (llmName.get(p.llmConfigId) ?? p.llmConfigId) : "-"}</TableCell>
                <TableCell className="max-w-[14rem] truncate text-xs">
                  {(channelMap.get(p.id) ?? []).join("、") || "-"}
                </TableCell>
                <TableCell>
                  {p.deletedAt ? (
                    <Badge variant="destructive">已删除</Badge>
                  ) : (
                    <Badge variant={p.localPath ? "outline" : "secondary"}>
                      {p.localPath ? "已克隆" : "未克隆"}
                    </Badge>
                  )}
                </TableCell>
                {isAdmin && (
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-2">
                      {p.deletedAt ? (
                        <RestoreProjectDialog
                          project={{
                            id: p.id,
                            name: p.name,
                            platform: p.platform,
                            apiBaseUrl: p.apiBaseUrl,
                            defaultBranch: p.defaultBranch,
                            archivedConnectionName: p.archivedConnectionName,
                          }}
                          llmOptions={llmOptions}
                          notifyOptions={notifyOptions}
                          connections={connectionRows}
                        />
                      ) : (
                        <>
                          <ToggleProjectReviewButton
                            projectId={p.id}
                            enabled={p.codeReviewEnabled}
                          />
                          <ProjectDialog
                            mode="edit"
                            project={{
                              ...p,
                              connectionName: conn?.name ?? null,
                              connectionEnabled: conn?.enabled ?? null,
                            }}
                            llmOptions={llmOptions}
                            notifyOptions={notifyOptions}
                            notifyConfigIds={notifyIdsByProject.get(p.id) ?? []}
                            connections={connectionRows}
                            trigger={
                              <Button variant="outline" size="sm">
                                编辑
                              </Button>
                            }
                          />
                          <ManualReviewButton projectId={p.id} />
                          <ProjectRowMenu projectId={p.id} />
                        </>
                      )}
                    </div>
                  </TableCell>
                )}
              </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
      <Pagination basePath="/projects" page={page} pageSize={paging.pageSize} total={total} params={sp} />
    </div>
  )
}
