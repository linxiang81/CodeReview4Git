import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core"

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
})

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

export const notifyChannels = sqliteTable("notify_channels", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  projectId: integer("project_id").notNull().references(() => projects.id),
  dingtalkWebhookUrl: text("dingtalk_webhook_url"),
  dingtalkSecretEnc: text("dingtalk_secret_enc"),
  feishuWebhookUrl: text("feishu_webhook_url"),
  feishuSecretEnc: text("feishu_secret_enc"),
})

export const systemSettings = sqliteTable("system_settings", {
  key: text("key").primaryKey(),
  value: text("value"),
})
