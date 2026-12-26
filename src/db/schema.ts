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

/**
 * 可复用的 Git 连接（一条 = 一个平台实例 + 一套 HTTPS 凭据）。
 *
 * 凭据只存在这一张表里；projects 侧只保留 git_connection_id 引用，
 * 以及 platform / api_base_url 两份**只读副本**（S2 冗余）：
 * webhook 验签、commit 浏览页链接这些路径读的是项目自己的副本，
 * 连接被删 / 被改都不会让历史数据错位。
 */
export const gitConnections = sqliteTable("git_connections", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().unique(),
  platform: text("platform", { enum: ["gitea", "gitlab", "github"] }).notNull(),
  apiBaseUrl: text("api_base_url").notNull(),
  usernameEnc: text("username_enc"),
  passwordEnc: text("password_enc").notNull(),
  /** false = 拒跑新审核任务（软下线）；停用的连接仍出现在项目下拉里 */
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  /**
   * 平台 API 是否可用（凭据能被平台 API 接受）。
   *
   * 为什么单独记一个字段：账号密码型凭据对平台 API 一律 401（各平台的
   * 认证头都只认 token），但它能正常 clone——这是**正常状态**而非错误。
   * 记下来是为了让列表页能显式区分「凭据是 token（webhook 可自动注册）」
   * 与「凭据是密码（webhook 需手工配置）」，避免用户等到 webhook 注册
   * 失败才发现。
   *
   * null = 尚未探测过。
   */
  apiVerified: integer("api_verified", { mode: "boolean" }),
  createdAt: text("created_at").notNull(),
  /**
   * 最后修改时间。
   *
   * 用途：并发编辑的可观测性。两个管理员同时改同一条连接时，
   * 光看最终值无法判断是谁改的；有了它至少能看出最后写入的时间，
   * 排查「我改的怎么没生效」有据可查。
   */
  updatedAt: text("updated_at"),
})

export const projects = sqliteTable("projects", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  gitUrl: text("git_url").notNull(),
  /**
   * 引用的 Git 连接。NULL = 未绑定连接（归档项目，或历史数据异常）。
   * 删除连接时置 NULL（ON DELETE SET NULL），归档项目因此不受影响。
   */
  gitConnectionId: integer("git_connection_id").references(() => gitConnections.id, {
    onDelete: "set null",
  }),
  /**
   * 连接平台 / API 地址的只读副本，建项目时从连接复制一次。
   *
   * 副本的意义：它记录的是**该项目的 webhook 实际注册在哪个地址**——
   * 注销 webhook 必须打到当初注册的那个地址，所以副本优先于连接的地址。
   * 连接被改 / 被删都不影响它（历史照常可用）。
   */
  platform: text("platform", { enum: ["gitea", "gitlab", "github"] }).notNull().default("gitea"),
  apiBaseUrl: text("api_base_url"),
  /** 归档时的连接名快照：连接被删后，恢复弹窗仍能告诉用户「原来用的是哪条连接」 */
  archivedConnectionName: text("archived_connection_name"),
  defaultBranch: text("default_branch"),
  webhookSecret: text("webhook_secret"),
  webhookPlatformId: integer("webhook_platform_id"),
  reviewMerge: integer("review_merge", { mode: "boolean" }).notNull().default(false),
  llmConfigId: integer("llm_config_id").references(() => llmConfigs.id),
  status: text("status", { enum: ["active", "disabled"] }).notNull().default("active"),
  /** 自动审核总开关（默认开启）：控制 push 自动审核与定时审核；手动审核/重试不受影响 */
  codeReviewEnabled: integer("code_review_enabled", { mode: "boolean" }).notNull().default(true),
  /** 是否启用定时审核（项目编辑弹窗第 3 步） */
  scheduleEnabled: integer("schedule_enabled", { mode: "boolean" }).notNull().default(false),
  /** 定时审核 cron 表达式（关闭时保留） */
  scheduleCron: text("schedule_cron"),
  /** 定时审核分支名（关闭时保留） */
  scheduleBranch: text("schedule_branch"),
  /** 项目级自定义提示词，附加到 OCR 审核上下文；空/null = 不附加 */
  reviewPrompt: text("review_prompt"),
  localPath: text("local_path"),
  createdAt: text("created_at").notNull(),
  /** 非空 = 已归档（删除但保留历史审核记录）；null = 正常项目 */
  deletedAt: text("deleted_at"),
})

export const reviewRecords = sqliteTable("review_records", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  projectId: integer("project_id").notNull().references(() => projects.id),
  triggerType: text("trigger_type", {
    enum: ["push", "manual_branch", "manual_commit", "retry", "schedule"],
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
    enum: ["queued", "running", "success", "partial", "failed", "skipped"],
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
