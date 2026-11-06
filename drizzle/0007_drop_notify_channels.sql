DROP TABLE `notify_channels`;
--> statement-breakpoint
DELETE FROM `system_settings` WHERE `key` IN ('system_dingtalk_webhook_url', 'system_dingtalk_secret', 'system_feishu_webhook_url', 'system_feishu_secret');
