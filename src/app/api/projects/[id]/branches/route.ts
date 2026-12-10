import { NextResponse } from "next/server"
import { eq } from "drizzle-orm"
import { getDb } from "@/db"
import { projects } from "@/db/schema"
import { requireAdmin, AuthError } from "@/lib/auth"
import { runGit } from "@/lib/git"
import { ARCHIVED_PROJECT_MESSAGE } from "@/lib/project-deletion"

export async function GET(request: Request, ctx: RouteContext<"/api/projects/[id]/branches">) {
  try {
    await requireAdmin()
  } catch (e) {
    const status = e instanceof AuthError ? e.status : 500
    return NextResponse.json({ error: (e as Error).message }, { status })
  }
  const { id } = await ctx.params
  const projectId = Number(id)
  const db = getDb()
  const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
  if (!project) {
    return NextResponse.json({ error: "项目不存在" }, { status: 404 })
  }
  if (project.deletedAt) {
    return NextResponse.json({ error: ARCHIVED_PROJECT_MESSAGE }, { status: 409 })
  }
  if (!project.localPath) {
    return NextResponse.json({ error: "项目尚未克隆" }, { status: 400 })
  }
  const r = await runGit(["-C", project.localPath, "branch", "-r", "--format=%(refname:short)"])
  if (r.code !== 0) {
    return NextResponse.json({ error: "无法列出分支" }, { status: 500 })
  }
  const branches = r.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.includes("HEAD"))
    .map((l) => (l.startsWith("origin/") ? l.slice(7) : l))
    .filter((l) => l !== "")
  return NextResponse.json({ branches: [...new Set(branches)] })
}
