import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import * as schema from "./schema"
import { getDbPath } from "@/lib/data-dir"

declare global {
  // eslint-disable-next-line no-var
  var __cr4g_sqlite: Database.Database | undefined
}

export function getSqlite(): Database.Database {
  if (!globalThis.__cr4g_sqlite) {
    const db = new Database(getDbPath())
    db.pragma("journal_mode = WAL")
    db.pragma("foreign_keys = ON")
    globalThis.__cr4g_sqlite = db
  }
  return globalThis.__cr4g_sqlite
}

export function getDb() {
  return drizzle(getSqlite(), { schema })
}

export type Db = ReturnType<typeof getDb>
export { schema }
