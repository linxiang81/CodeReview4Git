import { describe, it, expect } from "vitest"
import fs from "node:fs"
import path from "node:path"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import * as schema from "@/db/schema"

function applyPartialBackfill(db: Database.Database) {
  const sql = fs.readFileSync(
    path.join(process.cwd(), "drizzle", "0016_review_status_partial.sql"),
    "utf-8",
  )
  for (const stmt of sql.split("--> statement-breakpoint")) {
    const trimmed = stmt.trim()
    if (trimmed) db.exec(trimmed)
  }
}

describe("0016 历史 partial 记录回填", () => {
  it("只把带已知 partial 提示前缀的 success 记录改为 partial，且幂等", () => {
    const sqlite = new Database(":memory:")
    sqlite.pragma("foreign_keys = ON")
    try {
      const db = drizzle(sqlite, { schema })
      migrate(db, { migrationsFolder: "./drizzle" })
      const now = new Date().toISOString()
      const project = db.insert(schema.projects).values({
        name: "P", slug: "p", gitUrl: "https://example.invalid/p.git", createdAt: now,
      }).returning().get()
      function insert(values: Partial<typeof schema.reviewRecords.$inferInsert>) {
        return db.insert(schema.reviewRecords).values({
          projectId: project.id,
          triggerType: "push",
          createdAt: now,
          ...values,
        }).returning().get()
      }
      const legacyPartial = insert({
        status: "success",
        errorMessage: "部分文件审核失败：2/17（provider）",
        commentsCount: 23,
        reportPath: "/data/reviews/155.json",
      })
      const complete = insert({ status: "success" })
      const failed = insert({ status: "failed", errorMessage: "LLM 认证失败" })
      const skipped = insert({ status: "skipped", skipReason: "already_reviewed" })
      const partial = insert({ status: "partial", errorMessage: "部分文件审核失败：1/2" })

      applyPartialBackfill(sqlite)
      applyPartialBackfill(sqlite)

      const rows = db.select().from(schema.reviewRecords).all()
      const byId = new Map(rows.map((r) => [r.id, r]))
      expect(byId.get(legacyPartial.id)).toMatchObject({
        status: "partial",
        errorMessage: "部分文件审核失败：2/17（provider）",
        commentsCount: 23,
        reportPath: "/data/reviews/155.json",
      })
      expect(byId.get(complete.id)?.status).toBe("success")
      expect(byId.get(failed.id)?.status).toBe("failed")
      expect(byId.get(skipped.id)?.status).toBe("skipped")
      expect(byId.get(partial.id)?.status).toBe("partial")
    } finally {
      sqlite.close()
    }
  })
})
