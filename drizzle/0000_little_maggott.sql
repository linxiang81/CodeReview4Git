CREATE TABLE `llm_configs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`base_url` text NOT NULL,
	`api_key_enc` text NOT NULL,
	`model_name` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `notify_channels` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`dingtalk_webhook_url` text,
	`dingtalk_secret_enc` text,
	`feishu_webhook_url` text,
	`feishu_secret_enc` text,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`git_url` text NOT NULL,
	`auth_type` text DEFAULT 'https' NOT NULL,
	`username_enc` text,
	`password_enc` text,
	`ssh_key_enc` text,
	`platform` text DEFAULT 'gitea' NOT NULL,
	`api_base_url` text,
	`default_branch` text,
	`webhook_secret` text,
	`webhook_platform_id` integer,
	`review_merge` integer DEFAULT false NOT NULL,
	`llm_config_id` integer,
	`status` text DEFAULT 'active' NOT NULL,
	`local_path` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`llm_config_id`) REFERENCES `llm_configs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `projects_slug_unique` ON `projects` (`slug`);--> statement-breakpoint
CREATE TABLE `push_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`branch` text NOT NULL,
	`before_sha` text NOT NULL,
	`after_sha` text NOT NULL,
	`commit_count` integer DEFAULT 0 NOT NULL,
	`pusher_name` text,
	`pusher_email` text,
	`authors_json` text,
	`received_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `review_records` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`trigger_type` text NOT NULL,
	`from_ref` text,
	`to_ref` text,
	`commit_sha` text,
	`branch` text,
	`main_author_name` text,
	`main_author_email` text,
	`authors_json` text,
	`status` text DEFAULT 'queued' NOT NULL,
	`skip_reason` text,
	`error_message` text,
	`comments_count` integer,
	`ocr_session_uuid` text,
	`report_path` text,
	`llm_config_id` integer,
	`retry_of_id` integer,
	`queued_at` text,
	`started_at` text,
	`finished_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`llm_config_id`) REFERENCES `llm_configs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`expires_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `system_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text
);
--> statement-breakpoint
CREATE TABLE `users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`username` text NOT NULL,
	`display_name` text NOT NULL,
	`email` text,
	`password_hash` text NOT NULL,
	`role` text DEFAULT 'user' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`must_change_password` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_username_unique` ON `users` (`username`);