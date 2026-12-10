import { redirect } from "next/navigation"
import { asc } from "drizzle-orm"
import { getDb } from "@/db"
import { gitConnections } from "@/db/schema"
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
  CreateGitConnectionButton,
  DeleteGitConnectionButton,
  EditGitConnectionButton,
  ToggleGitConnectionButton,
} from "@/components/git-connections"
import { Pagination } from "@/components/pagination"
import { listConnections, previewPassword, resolveUsername } from "@/lib/git-connections"

export const dynamic = "force-dynamic"

export default async function GitConnectionsPage(props: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  const me = await getSessionUser()
  if (!me) redirect("/login")
  if (me.role !== "admin") redirect("/")

  const sp = await props.searchParams
  const paging = parsePagingParams(sp)

  const db = getDb()
  const all = listConnections(db)
  const total = all.length
  const totalPages = Math.max(1, Math.ceil(total / paging.pageSize))
  const page = Math.min(paging.page, totalPages)
  const rows = all.slice((page - 1) * paging.pageSize, page * paging.pageSize)

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Git 连接</h1>
        <CreateGitConnectionButton />
      </div>
      <p className="text-sm text-muted-foreground">
        一条连接 = 一个 Git 平台实例 + 一套登录凭据。添加项目时只需选择连接并填仓库地址，
        不再逐个项目填写登录信息。仅支持 HTTPS（Token / 密码）认证。
      </p>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>ID</TableHead>
              <TableHead>名称</TableHead>
              <TableHead>平台</TableHead>
              <TableHead>API 地址</TableHead>
              <TableHead>用户名</TableHead>
              <TableHead>凭据</TableHead>
              <TableHead>引用项目</TableHead>
              <TableHead>平台 API</TableHead>
              <TableHead>状态</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={10} className="text-center text-muted-foreground">
                  暂无 Git 连接
                </TableCell>
              </TableRow>
            )}
            {rows.map((c) => (
              <TableRow key={c.id}>
                <TableCell>{c.id}</TableCell>
                <TableCell className="font-medium">{c.name}</TableCell>
                <TableCell>{c.platform}</TableCell>
                <TableCell className="font-mono text-xs">{c.apiBaseUrl}</TableCell>
                <TableCell className="text-xs">{resolveUsername(c) ?? "-"}</TableCell>
                <TableCell className="font-mono text-xs">{previewPassword(c.passwordEnc)}</TableCell>
                <TableCell className="text-xs">
                  {c.activeProjectCount}
                  {c.archivedProjectCount > 0 && (
                    <span className="text-muted-foreground">（+{c.archivedProjectCount} 已删除）</span>
                  )}
                </TableCell>
                <TableCell>
                  {c.apiVerified === null ? (
                    <span className="text-xs text-muted-foreground">未探测</span>
                  ) : c.apiVerified ? (
                    <Badge variant="outline">可用</Badge>
                  ) : (
                    <Badge variant="secondary" title="凭据不是 Access Token，无法自动注册 webhook；克隆不受影响">
                      不可用
                    </Badge>
                  )}
                </TableCell>
                <TableCell>
                  <Badge variant={c.enabled ? "outline" : "secondary"}>
                    {c.enabled ? "启用" : "停用"}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  <div className="inline-flex items-center gap-2">
                    <ToggleGitConnectionButton connectionId={c.id} enabled={c.enabled} />
                    <EditGitConnectionButton
                      connection={{
                        id: c.id,
                        name: c.name,
                        platform: c.platform,
                        apiBaseUrl: c.apiBaseUrl,
                        username: resolveUsername(c),
                        passwordPreview: previewPassword(c.passwordEnc),
                        enabled: c.enabled,
                      }}
                    />
                    <DeleteGitConnectionButton connectionId={c.id} name={c.name} />
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Pagination
        basePath="/git-connections"
        page={page}
        pageSize={paging.pageSize}
        total={total}
        params={sp}
      />
    </div>
  )
}
