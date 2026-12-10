import { redirect } from "next/navigation"
import { asc, isNull, sql } from "drizzle-orm"
import { getDb } from "@/db"
import { llmConfigs, projects } from "@/db/schema"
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
import { CreateLlmButton, TestLlmButton, EditLlmButton, DeleteLlmButton } from "@/components/llm-configs"
import { Pagination } from "@/components/pagination"

export const dynamic = "force-dynamic"

export default async function LlmConfigsPage(props: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  const me = await getSessionUser()
  if (!me) redirect("/login")
  if (me.role !== "admin") redirect("/")

  const sp = await props.searchParams
  const paging = parsePagingParams(sp)

  const db = getDb()
  const total = db.select({ c: sql<number>`count(*)` }).from(llmConfigs).get()?.c ?? 0
  const totalPages = Math.max(1, Math.ceil(total / paging.pageSize))
  const page = Math.min(paging.page, totalPages)
  const rows = db
    .select({
      id: llmConfigs.id,
      name: llmConfigs.name,
      baseUrl: llmConfigs.baseUrl,
      modelName: llmConfigs.modelName,
      enabled: llmConfigs.enabled,
    })
    .from(llmConfigs)
    .orderBy(asc(llmConfigs.id))
    .limit(paging.pageSize)
    .offset((page - 1) * paging.pageSize)
    .all()
  const usedIds = new Set(
    db
      .select({ id: projects.llmConfigId })
      .from(projects)
      .where(isNull(projects.deletedAt))
      .all()
      .map((p) => p.id),
  )

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">LLM 配置</h1>
        <CreateLlmButton />
      </div>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>ID</TableHead>
              <TableHead>名称</TableHead>
              <TableHead>Base URL</TableHead>
              <TableHead>模型</TableHead>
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
                <TableCell className="font-mono text-xs">{c.baseUrl}</TableCell>
                <TableCell className="font-mono text-xs">{c.modelName}</TableCell>
                <TableCell>
                  <Badge variant={c.enabled ? "outline" : "secondary"}>
                    {c.enabled ? "启用" : "停用"}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  <div className="inline-flex items-center gap-2">
                    <TestLlmButton configId={c.id} />
                    <EditLlmButton config={c} />
                    <DeleteLlmButton configId={c.id} inUse={usedIds.has(c.id)} />
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Pagination basePath="/llm-configs" page={page} pageSize={paging.pageSize} total={total} params={sp} />
    </div>
  )
}
