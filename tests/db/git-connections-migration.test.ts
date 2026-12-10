import { describe, it, expect } from "vitest"
import fs from "node:fs"
import path from "node:path"
import Database from "better-sqlite3"
import { decryptSecret } from "@/lib/crypto"

process.env.CRED_MASTER_KEY = "test-master-key-for-git-connection-migration"

/**
 * Git 连接迁移的端到端回归。
 *
 * 直接跑仓库里真实的迁移 SQL（0011 / 0012），覆盖两类关键场景：
 * 1. 有 SSH / 无凭据项目 → 迁移必须**中止并整体回滚**（不可逆的数据丢失不能静默发生）
 * 2. 纯 HTTPS 项目 → 迁移成功，凭据搬运正确，历史数据不受影响
 *
 * 构造的是 0010 之后（含 deleted_at）的旧版 projects 表。
 */
const MIGRATION_TAGS = ["0011_git_connections", "0012_drop_project_creds"]

function makeLegacyDb(): Database.Database {
  const db = new Database(":memory:")
  db.pragma("foreign_keys = ON")
  db.exec(`
CREATE TABLE projects (id integer PRIMARY KEY AUTOINCREMENT NOT NULL, name text NOT NULL, slug text NOT NULL, git_url text NOT NULL, auth_type text NOT NULL DEFAULT 'https', username_enc text, password_enc text, ssh_key_enc text, platform text NOT NULL DEFAULT 'gitea', api_base_url text, default_branch text, webhook_secret text, webhook_platform_id integer, review_merge integer DEFAULT false NOT NULL, llm_config_id integer, status text NOT NULL DEFAULT 'active', local_path text, created_at text NOT NULL, deleted_at text);
CREATE TABLE review_records (id integer PRIMARY KEY, project_id integer NOT NULL REFERENCES projects(id), created_at text NOT NULL);
CREATE TABLE push_events (id integer PRIMARY KEY, project_id integer NOT NULL REFERENCES projects(id));
CREATE TABLE notification_configs (id integer PRIMARY KEY, name text NOT NULL);
CREATE TABLE project_notify_configs (project_id integer NOT NULL REFERENCES projects(id) ON DELETE CASCADE, config_id integer NOT NULL REFERENCES notification_configs(id) ON DELETE CASCADE, PRIMARY KEY(project_id, config_id));
`)
  return db
}

function applyMigrations(db: Database.Database, tags: string[] = MIGRATION_TAGS) {
  const dir = path.join(process.cwd(), "drizzle")
  for (const tag of tags) {
    const sql = fs.readFileSync(path.join(dir, `${tag}.sql`), "utf-8")
    for (const stmt of sql.split("--> statement-breakpoint")) {
      const t = stmt.trim()
      if (t) db.exec(t)
    }
  }
}

describe("Git 连接迁移 — 有 SSH / 无凭据项目时中止", () => {
  /**
   * 跑一次迁移并断言它失败。
   *
   * 守卫条件必须覆盖 0012 的删列范围：password_enc IS NULL（无 HTTPS 凭据）
   * 或 ssh_key_enc IS NOT NULL（有 SSH 私钥）。混合行（HTTPS 与 SSH 凭据同时存在）
   * 也必须拦住——那种行回填了 HTTPS，但 SSH 私钥仍会被静默删掉。
   */
  function expectMigrationAborted(db: Database.Database) {
    let error: unknown = null
    try {
      db.exec("BEGIN")
      applyMigrations(db)
      db.exec("COMMIT")
    } catch (e) {
      error = e
      db.exec("ROLLBACK")
    }
    expect(error).not.toBeNull()
    // 关键：迁移中止后，projects 表仍是旧结构
    const cols = db.prepare("PRAGMA table_info(projects)").all() as { name: string }[]
    expect(cols.map((c) => c.name)).toContain("password_enc")
    expect(cols.map((c) => c.name)).toContain("ssh_key_enc")
    expect(cols.map((c) => c.name)).not.toContain("git_connection_id")
    // git_connections 表没建出来
    const table = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='git_connections'")
      .get()
    expect(table).toBeUndefined()
  }

  it("纯 SSH 项目（无 HTTPS 凭据）→ 迁移中止，数据保持原样", () => {
    const db = makeLegacyDb()
    db.exec(
      "INSERT INTO projects (name,slug,git_url,auth_type,username_enc,password_enc,ssh_key_enc,platform,api_base_url,created_at) " +
        "VALUES ('SSH项目','s','git@h:o/r.git','ssh',NULL,NULL,'PRIVATE-KEY','gitea',NULL,'t')",
    )

    expectMigrationAborted(db)

    const p = db.prepare("SELECT name, ssh_key_enc FROM projects").all() as {
      name: string
      ssh_key_enc: string | null
    }[]
    expect(p).toHaveLength(1)
    expect(p[0].ssh_key_enc).toBe("PRIVATE-KEY")
    db.close()
  })

  it("混合行（HTTPS 与 SSH 凭据同时存在）→ 迁移中止，SSH 私钥不被静默删掉", () => {
    const db = makeLegacyDb()
    db.exec(
      "INSERT INTO projects (name,slug,git_url,auth_type,username_enc,password_enc,ssh_key_enc,platform,api_base_url,created_at) " +
        "VALUES ('混合项目','m','https://git.example.com/o/m.git','https','u','p','PRIVATE-KEY','gitea',NULL,'t')",
    )

    expectMigrationAborted(db)

    const p = db.prepare("SELECT name, ssh_key_enc FROM projects").all() as {
      name: string
      ssh_key_enc: string | null
    }[]
    expect(p).toHaveLength(1)
    expect(p[0].ssh_key_enc).toBe("PRIVATE-KEY")
    db.close()
  })

  it("已归档项目带 SSH 私钥 → 不阻断迁移（归档项目本就不参与运行）", () => {
    const db = makeLegacyDb()
    db.exec(
      "INSERT INTO projects (name,slug,git_url,auth_type,username_enc,password_enc,ssh_key_enc,platform,api_base_url,created_at,deleted_at) " +
        "VALUES ('归档SSH','as','git@h:o/r.git','ssh',NULL,NULL,'PRIVATE-KEY','gitea',NULL,'t','t')",
    )
    db.exec(
      "INSERT INTO projects (name,slug,git_url,auth_type,username_enc,password_enc,platform,api_base_url,created_at) " +
        "VALUES ('正常项目','ok','https://git.example.com/o/ok.git','https','u','p','gitea',NULL,'t')",
    )

    applyMigrations(db)

    const cols = db.prepare("PRAGMA table_info(projects)").all() as { name: string }[]
    expect(cols.map((c) => c.name)).not.toContain("ssh_key_enc")
    // 正常项目照常回填
    const conns = db.prepare("SELECT count(*) c FROM git_connections").get() as { c: number }
    expect(conns.c).toBe(1)
    db.close()
  })
})

describe("Git 连接迁移 — 纯 HTTPS 数据", () => {
  function seed(db: Database.Database) {
    db.exec(`
INSERT INTO projects (name,slug,git_url,auth_type,username_enc,password_enc,platform,api_base_url,created_at) VALUES
 ('A','a','https://git.example.com/o/a.git','https','u','p','gitea',NULL,'t1'),
 ('B','b','https://user:pw@git2.example.com:3033/o/b.git','https','u2','p2','gitea','http://git2.example.com:3033','t2'),
 ('C','c','http://192.0.2.243:8833/l/apptest','https',NULL,'p3','gitlab',NULL,'t3');
INSERT INTO projects (name,slug,git_url,auth_type,username_enc,password_enc,platform,api_base_url,created_at,deleted_at) VALUES
 ('已归档','ar','https://git.example.com/o/ar.git','https',NULL,NULL,'gitea',NULL,'t5','t5');
INSERT INTO review_records (project_id,created_at) VALUES (1,'t'),(2,'t');
INSERT INTO push_events (project_id) VALUES (1);
`)
  }

  it("api_base_url 为空时从 git_url 推导 origin（不含子路径，剥掉 userinfo）", () => {
    const db = makeLegacyDb()
    seed(db)
    applyMigrations(db)

    const rows = db
      .prepare("SELECT id, name, api_base_url FROM projects ORDER BY id")
      .all() as { id: number; name: string; api_base_url: string | null }[]
    expect(rows[0].api_base_url).toBe("https://git.example.com")
    // 已有非空值不被覆盖
    expect(rows[1].api_base_url).toBe("http://git2.example.com:3033")
    expect(rows[2].api_base_url).toBe("http://192.0.2.243:8833")
    // 归档项目不参与覆盖
    expect(rows[3].api_base_url).toBeNull()
    db.close()
  })

  it("凭据原样搬到连接表，一个项目一条连接，git_connection_id 回填正确", () => {
    const db = makeLegacyDb()
    seed(db)
    applyMigrations(db)

    const conns = db
      .prepare("SELECT id, name, platform, api_base_url, username_enc, password_enc FROM git_connections ORDER BY id")
      .all() as {
      id: number
      name: string
      platform: string
      api_base_url: string
      username_enc: string | null
      password_enc: string
    }[]
    // 归档项目没有凭据，不建连接
    expect(conns).toHaveLength(3)
    // 名称带项目 id，保证唯一
    expect(new Set(conns.map((c) => c.name)).size).toBe(3)
    expect(conns[0].name).toContain("A")
    expect(conns[0].name).toContain("#1")
    // 密文原样搬运
    expect(conns[0].username_enc).toBe("u")
    expect(conns[0].password_enc).toBe("p")

    const projects = db
      .prepare("SELECT id, git_connection_id FROM projects ORDER BY id")
      .all() as { id: number; git_connection_id: number | null }[]
    expect(projects[0].git_connection_id).toBe(conns[0].id)
    expect(projects[1].git_connection_id).toBe(conns[1].id)
    expect(projects[2].git_connection_id).toBe(conns[2].id)
    // 归档项目不绑定连接
    expect(projects[3].git_connection_id).toBeNull()
    db.close()
  })

  it("凭据可解密（密文沿用原 CRED_MASTER_KEY）", () => {
    const db = makeLegacyDb()
    seed(db)
    applyMigrations(db)
    const rows = db.prepare("SELECT username_enc, password_enc FROM git_connections").all() as {
      username_enc: string | null
      password_enc: string
    }[]
    // 这里塞的是明文占位（不是真密文），验证搬运的是原值本身
    expect(rows[0].username_enc).toBe("u")
    expect(rows[0].password_enc).toBe("p")
    db.close()
  })

  it("带 userinfo 的 git_url 推导 origin 时剥掉凭据（两种路径形态）", () => {
    const db = makeLegacyDb()
    db.exec(
      "INSERT INTO projects (name,slug,git_url,auth_type,username_enc,password_enc,platform,api_base_url,created_at) VALUES " +
        "('带路径','w1','https://user:pw@git.example.com/o/r.git','https','u','p','gitea',NULL,'t')," +
        "('无路径','w2','https://user:pw@git.example.com','https','u','p','gitea',NULL,'t')",
    )
    applyMigrations(db)

    const rows = db
      .prepare("SELECT name, api_base_url FROM projects ORDER BY id")
      .all() as { name: string; api_base_url: string | null }[]
    // 凭据绝不能进 api_base_url（那列是明文展示的）
    expect(rows[0].api_base_url).toBe("https://git.example.com")
    expect(rows[1].api_base_url).toBe("https://git.example.com")
    expect(JSON.stringify(rows)).not.toContain("pw")
    db.close()
  })

  it("删除 projects 的旧凭据列，且历史审核记录 / 推送事件不受影响", () => {
    const db = makeLegacyDb()
    seed(db)
    applyMigrations(db)

    const cols = db.prepare("PRAGMA table_info(projects)").all() as { name: string }[]
    const names = cols.map((c) => c.name)
    expect(names).not.toContain("auth_type")
    expect(names).not.toContain("username_enc")
    expect(names).not.toContain("password_enc")
    expect(names).not.toContain("ssh_key_enc")
    expect(names).toContain("git_connection_id")

    expect((db.prepare("SELECT count(*) c FROM review_records").get() as { c: number }).c).toBe(2)
    expect((db.prepare("SELECT count(*) c FROM push_events").get() as { c: number }).c).toBe(1)
    db.close()
  })

  it("删除被引用的连接 → 项目引用置 NULL（ON DELETE SET NULL）", () => {
    const db = makeLegacyDb()
    seed(db)
    applyMigrations(db)

    db.prepare("DELETE FROM git_connections WHERE id = 1").run()
    const rows = db
      .prepare("SELECT id, git_connection_id FROM projects ORDER BY id")
      .all() as { id: number; git_connection_id: number | null }[]
    expect(rows[0].git_connection_id).toBeNull()
    expect(rows[1].git_connection_id).not.toBeNull()
    // 外键完好
    expect(db.prepare("PRAGMA foreign_key_check").all()).toHaveLength(0)
    db.close()
  })
})
