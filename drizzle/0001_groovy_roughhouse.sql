CREATE INDEX `push_events_received_at_idx` ON `push_events` (`received_at`);--> statement-breakpoint
DELETE FROM system_settings WHERE key GLOB 'weekly_report_[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]';
