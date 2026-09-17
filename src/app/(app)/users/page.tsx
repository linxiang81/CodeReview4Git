import { redirect } from "next/navigation"
import { and, asc, eq, sql } from "drizzle-orm"
import { getDb } from "@/db"
import { users } from "@/db/schema"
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
import { CreateUserButton } from "@/components/create-user-button"
import { ToggleUserStatusButton } from "@/components/toggle-user-status-button"
import { ResetUserPasswordButton } from "@/components/reset-user-password-button"
import { LocalTime } from "@/components/local-time"
import { Pagination } from "@/components/pagination"

export const dynamic = "force-dynamic"

export default async function UsersPage(props: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  const me = await getSessionUser()
  if (!me) redirect("/login")
  if (me.role !== "admin") redirect("/")

  const sp = await props.searchParams
  const paging = parsePagingParams(sp)

  const db = getDb()
  const total = db.select({ c: sql<number>`count(*)` }).from(users).get()?.c ?? 0
  const totalPages = Math.max(1, Math.ceil(total / paging.pageSize))
  const page = Math.min(paging.page, totalPages)
  const rows = db
    .select({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      email: users.email,
      role: users.role,
      status: users.status,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(asc(users.id))
    .limit(paging.pageSize)
    .offset((page - 1) * paging.pageSize)
    .all()
  const activeAdmins =
    db
      .select({ c: sql<number>`count(*)` })
      .from(users)
      .where(and(eq(users.role, "admin"), eq(users.status, "active")))
      .get()?.c ?? 0

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">用户管理</h1>
        <CreateUserButton />
      </div>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>ID</TableHead>
              <TableHead>用户名</TableHead>
              <TableHead>显示名</TableHead>
              <TableHead>邮箱</TableHead>
              <TableHead>角色</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>创建时间</TableHead>
              <TableHead className="text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((u) => (
              <TableRow key={u.id}>
                <TableCell>{u.id}</TableCell>
                <TableCell className="font-medium">{u.username}</TableCell>
                <TableCell>{u.displayName}</TableCell>
                <TableCell>{u.email ?? "-"}</TableCell>
                <TableCell>
                  <Badge variant={u.role === "admin" ? "default" : "secondary"}>
                    {u.role === "admin" ? "管理员" : "用户"}
                  </Badge>
                </TableCell>
                <TableCell>
                  <Badge variant={u.status === "active" ? "outline" : "destructive"}>
                    {u.status === "active" ? "启用" : "禁用"}
                  </Badge>
                </TableCell>
                <TableCell>
                  <LocalTime utc={u.createdAt} dateOnly />
                </TableCell>
                <TableCell className="text-right">
                  <div className="inline-flex items-center gap-2">
                    <ResetUserPasswordButton userId={u.id} username={u.username} disabled={u.id === me.id} />
                    <ToggleUserStatusButton
                      userId={u.id}
                      status={u.status}
                      disabled={u.role === "admin" && u.status === "active" && activeAdmins <= 1}
                    />
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Pagination basePath="/users" page={page} pageSize={paging.pageSize} total={total} params={sp} />
    </div>
  )
}
