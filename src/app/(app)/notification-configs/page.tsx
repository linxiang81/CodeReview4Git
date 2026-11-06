import { redirect } from "next/navigation"
import { asc, inArray, sql } from "drizzle-orm"
import { getDb } from "@/db"
import { notificationConfigs, projectNotifyConfigs, systemNotifyConfigs } from "@/db/schema"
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
import {
  CreateNotifyConfigButton,
  DeleteNotifyConfigButton,
  EditNotifyConfigButton,
  TestNotifyConfigButton,
} from "@/components/notification-configs"
import { Pagination } from "@/components/pagination"
import { previewWebhookUrl } from "@/lib/notification-configs"

export const dynamic = "force-dynamic"

export default async function NotificationConfigsPage(props: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  const me = await getSessionUser()
  if (!me) redirect("/login")
  if (me.role !== "admin") redirect("/")

  const sp = await props.searchParams
  const paging = parsePagingParams(sp)

  const db = getDb()
  const total = db.select({ c: sql<number>`count(*)` }).from(notificationConfigs).get()?.c ?? 0
  const totalPages = Math.max(1, Math.ceil(total / paging.pageSize))
  const page = Math.min(paging.page, totalPages)
  const rows = db
    .select({
      id: notificationConfigs.id,
      name: notificationConfigs.name,
      platform: notificationConfigs.platform,
      webhookUrlEnc: notificationConfigs.webhookUrlEnc,
      secretEnc: notificationConfigs.secretEnc,
      enabled: notificationConfigs.enabled,
    })
    .from(notificationConfigs)
    .orderBy(asc(notificationConfigs.id))
    .limit(paging.pageSize)
    .offset((page - 1) * paging.pageSize)
    .all()

  // 被项目或系统引用的配置不允许删除；只查本页这批 id，避免全表扫描
  const pageIds = rows.map((r) => r.id)
  const usedIds = new Set<number>()
  if (pageIds.length > 0) {
    for (const r of db
      .select({ id: projectNotifyConfigs.configId })
      .from(projectNotifyConfigs)
      .where(inArray(projectNotifyConfigs.configId, pageIds))
      .all()) {
      usedIds.add(r.id)
    }
    for (const r of db
      .select({ id: systemNotifyConfigs.configId })
      .from(systemNotifyConfigs)
      .where(inArray(systemNotifyConfigs.configId, pageIds))
      .all()) {
      usedIds.add(r.id)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">通知配置</h1>
        <CreateNotifyConfigButton />
      </div>
      <p className="text-sm text-muted-foreground">
        一条通知配置对应一个机器人（钉钉或飞书）。项目与系统设置中按需勾选引用；全不勾选即不推送。
      </p>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>ID</TableHead>
              <TableHead>名称</TableHead>
              <TableHead>平台</TableHead>
              <TableHead>Webhook</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="text-center text-muted-foreground">
                  暂无配置
                </TableCell>
              </TableRow>
            )}
            {rows.map((c) => (
              <TableRow key={c.id}>
                <TableCell>{c.id}</TableCell>
                <TableCell className="font-medium">{c.name}</TableCell>
                <TableCell>{c.platform === "dingtalk" ? "钉钉" : "飞书"}</TableCell>
                <TableCell className="font-mono text-xs">{previewWebhookUrl(c.webhookUrlEnc)}</TableCell>
                <TableCell>
                  <Badge variant={c.enabled ? "outline" : "secondary"}>
                    {c.enabled ? "启用" : "停用"}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  <div className="inline-flex items-center gap-2">
                    <TestNotifyConfigButton configId={c.id} />
                    <EditNotifyConfigButton
                      config={{
                        id: c.id,
                        name: c.name,
                        platform: c.platform,
                        enabled: c.enabled,
                        hasSecret: !!c.secretEnc,
                        webhookPreview: previewWebhookUrl(c.webhookUrlEnc),
                      }}
                    />
                    <DeleteNotifyConfigButton configId={c.id} inUse={usedIds.has(c.id)} />
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Pagination
        basePath="/notification-configs"
        page={page}
        pageSize={paging.pageSize}
        total={total}
        params={sp}
      />
    </div>
  )
}
