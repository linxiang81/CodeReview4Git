CREATE TABLE `notification_configs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`platform` text NOT NULL,
	`webhook_url_enc` text NOT NULL,
	`secret_enc` text,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `project_notify_configs` (
	`project_id` integer NOT NULL,
	`config_id` integer NOT NULL,
	PRIMARY KEY(`project_id`, `config_id`),
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`config_id`) REFERENCES `notification_configs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `system_notify_configs` (
	`scope` text NOT NULL,
	`config_id` integer NOT NULL,
	PRIMARY KEY(`scope`, `config_id`),
	FOREIGN KEY (`config_id`) REFERENCES `notification_configs`(`id`) ON UPDATE no action ON DELETE cascade
);
