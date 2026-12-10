import { sql } from "drizzle-orm"
import { sqliteTable, text, integer, index, primaryKey } from "drizzle-orm/sqlite-core"

export const users = sqliteTable("users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull().unique(),
  displayName: text("display_name").notNull(),
  email: text("email"),
  passwordHash: text("password_hash").notNull(),
  role: text("role", { enum: ["admin", "user"] }).notNull().default("user"),
  status: text("status", { enum: ["active", "disabled"] }).notNull().default("active"),
  mustChangePassword: integer("must_change_password", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
})

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
})

export const llmConfigs = sqliteTable("llm_configs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  baseUrl: text("base_url").notNull(),
  apiKeyEnc: text("api_key_enc").notNull(),
  modelName: text("model_name").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
})

export const projects = sqliteTable("projects", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  gitUrl: text("git_url").notNull(),
  authType: text("auth_type", { enum: ["https", "ssh"] }).notNull().default("https"),
  usernameEnc: text("username_enc"),
  passwordEnc: text("password_enc"),
  sshKeyEnc: text("ssh_key_enc"),
  platform: text("platform", { enum: ["gitea", "gitlab", "github"] }).notNull().default("gitea"),
  apiBaseUrl: text("api_base_url"),
  defaultBranch: text("default_branch"),
  webhookSecret: text("webhook_secret"),
  webhookPlatformId: integer("webhook_platform_id"),
  reviewMerge: integer("review_merge", { mode: "boolean" }).notNull().default(false),
  llmConfigId: integer("llm_config_id").references(() => llmConfigs.id),
  status: text("status", { enum: ["active", "disabled"] }).notNull().default("active"),
  localPath: text("local_path"),
  createdAt: text("created_at").notNull(),
  /** 非空 = 已归档（删除但保留历史审核记录）；null = 正常项目 */
  deletedAt: text("deleted_at"),
})

export const reviewRecords = sqliteTable("review_records", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  projectId: integer("project_id").notNull().references(() => projects.id),
  triggerType: text("trigger_type", {
    enum: ["push", "manual_branch", "manual_commit", "retry"],
  }).notNull(),
  fromRef: text("from_ref"),
  toRef: text("to_ref"),
  commitSha: text("commit_sha"),
  branch: text("branch"),
  mainAuthorName: text("main_author_name"),
  mainAuthorEmail: text("main_author_email"),
  authorsJson: text("authors_json"),
  latestCommitterName: text("latest_committer_name"),
  latestCommitMessage: text("latest_commit_message"),
  status: text("status", {
    enum: ["queued", "running", "success", "failed", "skipped"],
  }).notNull().default("queued"),
  skipReason: text("skip_reason"),
  errorMessage: text("error_message"),
  commentsCount: integer("comments_count"),
  commitCount: integer("commit_count"),
  commitsJson: text("commits_json"),
  severityCounts: text("severity_counts"),
  categoryCounts: text("category_counts"),
  ocrSessionUuid: text("ocr_session_uuid"),
  reportPath: text("report_path"),
  llmConfigId: integer("llm_config_id").references(() => llmConfigs.id),
  retryOfId: integer("retry_of_id"),
  queuedAt: text("queued_at"),
  startedAt: text("started_at"),
  finishedAt: text("finished_at"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("review_records_to_ref_idx").on(sql`${table.toRef} collate nocase`),
  index("review_records_commit_sha_idx").on(sql`${table.commitSha} collate nocase`),
])

export const pushEvents = sqliteTable(
  "push_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    projectId: integer("project_id").notNull().references(() => projects.id),
    branch: text("branch").notNull(),
    beforeSha: text("before_sha").notNull(),
    afterSha: text("after_sha").notNull(),
    commitCount: integer("commit_count").notNull().default(0),
    pusherName: text("pusher_name"),
    pusherEmail: text("pusher_email"),
    authorsJson: text("authors_json"),
    receivedAt: text("received_at").notNull(),
  },
  (table) => [index("push_events_received_at_idx").on(table.receivedAt)],
)

/**
 * 可复用的通知配置（一条 = 一个平台的一个机器人）。
 * webhook 地址与加签密钥都加密存储，不回显到前端。
 */
export const notificationConfigs = sqliteTable("notification_configs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  platform: text("platform", { enum: ["dingtalk", "feishu"] }).notNull(),
  webhookUrlEnc: text("webhook_url_enc").notNull(),
  secretEnc: text("secret_enc"),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
})

/** 项目 ↔ 通知配置 多对多；全不选 = 不通知 */
export const projectNotifyConfigs = sqliteTable(
  "project_notify_configs",
  {
    projectId: integer("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    configId: integer("config_id")
      .notNull()
      .references(() => notificationConfigs.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.configId] }),
    // SQLite 不为外键自动建索引；反向查「哪些配置被引用」走这个索引
    index("project_notify_configs_config_id_idx").on(table.configId),
  ],
)

/** 系统位 ↔ 通知配置 多对多；scope 区分用途：report=周报（定时+手动），alert=LLM 失效告警 */
export const systemNotifyConfigs = sqliteTable(
  "system_notify_configs",
  {
    scope: text("scope", { enum: ["report", "alert"] }).notNull(),
    configId: integer("config_id")
      .notNull()
      .references(() => notificationConfigs.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.configId] }),
    index("system_notify_configs_config_id_idx").on(table.configId),
  ],
)

export const systemSettings = sqliteTable("system_settings", {
  key: text("key").primaryKey(),
  value: text("value"),
})
