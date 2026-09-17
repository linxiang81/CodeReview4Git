import { redirect } from "next/navigation"
import { asc, eq, sql } from "drizzle-orm"
import { getDb } from "@/db"
import { llmConfigs, notifyChannels, projects } from "@/db/schema"
import { getSessionUser } from "@/lib/auth"
import { parsePagingParams } from "@/lib/paging"
import { Badge } from "@/components/ui/badge"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { CreateProjectButton } from "@/components/create-project-button"
import { ProjectActionButtons } from "@/components/project-action-buttons"
import { NotifyChannelButton } from "@/components/project-notify-channel"
import { ManualReviewButton } from "@/components/manual-review-button"
import { EditProjectButton } from "@/components/edit-project-button"
import { Pagination } from "@/components/pagination"

export const dynamic = "force-dynamic"

export default async function ProjectsPage(props: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  const me = await getSessionUser()
  if (!me) redirect("/login")

  const sp = await props.searchParams
  const paging = parsePagingParams(sp)

  const db = getDb()
  const total = db.select({ c: sql<number>`count(*)` }).from(projects).get()?.c ?? 0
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
      authType: projects.authType,
      status: projects.status,
      localPath: projects.localPath,
      llmConfigId: projects.llmConfigId,
      webhookPlatformId: projects.webhookPlatformId,
    })
    .from(projects)
    .orderBy(asc(projects.id))
    .limit(paging.pageSize)
    .offset((page - 1) * paging.pageSize)
    .all()
  const channelRows = db
    .select({
      projectId: notifyChannels.projectId,
      dingtalkWebhookUrl: notifyChannels.dingtalkWebhookUrl,
      dingtalkSecretEnc: notifyChannels.dingtalkSecretEnc,
      feishuWebhookUrl: notifyChannels.feishuWebhookUrl,
      feishuSecretEnc: notifyChannels.feishuSecretEnc,
    })
    .from(notifyChannels)
    .all()
  const channelMap = new Map(channelRows.map((c) => [c.projectId, c]))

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

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">项目管理</h1>
        {isAdmin && <CreateProjectButton llmOptions={llmOptions} />}
      </div>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>ID</TableHead>
              <TableHead>名称</TableHead>
              <TableHead>仓库地址</TableHead>
              <TableHead>平台</TableHead>
              <TableHead>认证</TableHead>
              <TableHead>LLM</TableHead>
              <TableHead>状态</TableHead>
              {isAdmin && <TableHead className="text-right">操作</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={isAdmin ? 8 : 7} className="text-center text-muted-foreground">
                  暂无项目
                </TableCell>
              </TableRow>
            )}
            {rows.map((p) => (
              <TableRow key={p.id}>
                <TableCell>{p.id}</TableCell>
                <TableCell className="font-medium">
                  {p.name}
                  <div className="text-xs text-muted-foreground">{p.slug}</div>
                </TableCell>
                <TableCell className="max-w-xs truncate font-mono text-xs" title={p.gitUrl}>
                  {p.gitUrl}
                </TableCell>
                <TableCell>{p.platform}</TableCell>
                <TableCell>{p.authType.toUpperCase()}</TableCell>
                <TableCell>{p.llmConfigId ? (llmName.get(p.llmConfigId) ?? p.llmConfigId) : "-"}</TableCell>
                <TableCell>
                  <Badge variant={p.localPath ? "outline" : "secondary"}>
                    {p.localPath ? "已克隆" : "未克隆"}
                  </Badge>
                </TableCell>
                {isAdmin && (
                  <TableCell className="text-right">
                    <div className="flex flex-col items-end gap-1">
                      <div className="flex items-center gap-2">
                        <EditProjectButton project={p} llmOptions={llmOptions} />
                        <ProjectActionButtons projectId={p.id} />
                      </div>
                      <div className="flex items-center gap-2">
                        <ManualReviewButton projectId={p.id} />
                        <NotifyChannelButton
                          projectId={p.id}
                          initial={
                            channelMap.has(p.id)
                              ? {
                                  dingtalkUrl: channelMap.get(p.id)!.dingtalkWebhookUrl ?? "",
                                  feishuUrl: channelMap.get(p.id)!.feishuWebhookUrl ?? "",
                                  hasDingtalkSecret: !!channelMap.get(p.id)!.dingtalkSecretEnc,
                                  hasFeishuSecret: !!channelMap.get(p.id)!.feishuSecretEnc,
                                }
                              : null
                          }
                        />
                      </div>
                    </div>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Pagination basePath="/projects" page={page} pageSize={paging.pageSize} total={total} params={sp} />
    </div>
  )
}
