CREATE TABLE IF NOT EXISTS `not_found_logs` (
	`site_id` text NOT NULL,
	`path` text NOT NULL,
	`hits` integer DEFAULT 1 NOT NULL,
	`last_referer` text,
	`first_seen_at` text DEFAULT (datetime('now')) NOT NULL,
	`last_seen_at` text DEFAULT (datetime('now')) NOT NULL,
	PRIMARY KEY(`site_id`, `path`),
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_not_found_logs_site_hits` ON `not_found_logs` (`site_id`,`hits`,`last_seen_at`);--> statement-breakpoint
DROP INDEX IF EXISTS `idx_site_settings_site_key`;--> statement-breakpoint
DELETE FROM `site_settings` WHERE rowid NOT IN (SELECT MAX(rowid) FROM `site_settings` GROUP BY `site_id`, `key`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_site_settings_site_key` ON `site_settings` (`site_id`,`key`);--> statement-breakpoint
CREATE INDEX `idx_sites_closed` ON `sites` (`id`) WHERE "sites"."status" = 'suspended' OR "sites"."move_state" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_passkeys_credential` ON `passkey` (`credential_id`);--> statement-breakpoint
CREATE INDEX `idx_sessions_expires` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_site_auth_codes_expires` ON `site_auth_codes` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_site_invitations_expires` ON `site_invitations` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_site_sessions_expires` ON `site_sessions` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_verifications_expires` ON `verifications` (`expires_at`);--> statement-breakpoint
CREATE INDEX `idx_availability_blocks_site_feed` ON `availability_blocks` (`site_id`,`feed_id`);--> statement-breakpoint
CREATE INDEX `idx_availability_feeds_synced` ON `availability_feeds` (`last_synced_at`);--> statement-breakpoint
CREATE INDEX `idx_comments_item_status_created` ON `comments` (`item_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_comments_site_status_created` ON `comments` (`site_id`,`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_content_items_published_updated` ON `content_items` (`updated_at`) WHERE "content_items"."status" = 'published';--> statement-breakpoint
CREATE INDEX `idx_content_items_preview_token` ON `content_items` (`site_id`,`preview_token`) WHERE "content_items"."preview_token" IS NOT NULL;--> statement-breakpoint
CREATE INDEX `idx_content_revisions_item_kind_created` ON `content_revisions` (`item_id`,`kind`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `idx_media_site_url` ON `media` (`site_id`,`url`);--> statement-breakpoint
CREATE INDEX `idx_media_site_created` ON `media` (`site_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_video_assets_site_stream` ON `video_assets` (`site_id`,`cloudflare_stream_id`);--> statement-breakpoint
CREATE INDEX `idx_video_assets_stuck` ON `video_assets` (`status`,`created_at`) WHERE "video_assets"."status" IN ('processing', 'uploading');--> statement-breakpoint
CREATE INDEX `idx_video_assets_platform` ON `video_assets` (`site_id`) WHERE "video_assets"."stream_account" = 'platform';--> statement-breakpoint
CREATE INDEX `idx_audit_logs_created` ON `audit_logs` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_consent_logs_created` ON `consent_logs` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_notifications_site_type_created` ON `notifications` (`site_id`,`type`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_notifications_type_created` ON `notifications` (`type`,`created_at`);--> statement-breakpoint
CREATE INDEX `idx_notifications_created` ON `notifications` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_rate_limits_reset` ON `rate_limits` (`reset_at`);--> statement-breakpoint
CREATE INDEX `idx_site_usage_daily_metric_day` ON `site_usage_daily` (`metric`,`day`);--> statement-breakpoint
CREATE INDEX `idx_email_log_created` ON `email_log` (`created_at`);--> statement-breakpoint
CREATE INDEX `idx_email_messages_spam_created` ON `email_messages` (`created_at`) WHERE "email_messages"."status" = 'spam';--> statement-breakpoint
CREATE INDEX `idx_site_domains_pending_custom` ON `site_domains` (`last_checked_at`) WHERE "site_domains"."kind" = 'custom' AND "site_domains"."cf_custom_hostname_id" IS NOT NULL AND "site_domains"."live_notified_at" IS NULL;--> statement-breakpoint
CREATE INDEX `idx_chat_messages_site` ON `chat_messages` (`site_id`);