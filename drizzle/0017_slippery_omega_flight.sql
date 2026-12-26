ALTER TABLE `projects` ADD `schedule_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `projects` ADD `schedule_cron` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `schedule_branch` text;--> statement-breakpoint
ALTER TABLE `projects` ADD `review_prompt` text;