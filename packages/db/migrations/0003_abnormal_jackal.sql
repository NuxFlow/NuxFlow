ALTER TABLE `sites` ADD `suspended_reason` text;--> statement-breakpoint
ALTER TABLE `sites` ADD `email_disabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `site_auth_codes` ADD `impersonated_by` text;--> statement-breakpoint
ALTER TABLE `site_sessions` ADD `impersonated_by` text;--> statement-breakpoint
ALTER TABLE `users` ADD `banned` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `ban_reason` text;--> statement-breakpoint
ALTER TABLE `users` ADD `banned_at` text;--> statement-breakpoint
ALTER TABLE `media` ADD `variant_bytes` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `video_assets` ADD `reserved_minutes` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `hosting_subscriptions` ADD `stripe_price_id` text;--> statement-breakpoint
ALTER TABLE `hosting_subscriptions` ADD `unit_amount_minor` integer;--> statement-breakpoint
ALTER TABLE `hosting_subscriptions` ADD `currency` text;--> statement-breakpoint
ALTER TABLE `hosting_subscriptions` ADD `discount_percent` real;--> statement-breakpoint
ALTER TABLE `hosting_subscriptions` ADD `discount_amount_minor` integer;--> statement-breakpoint
ALTER TABLE `hosting_subscriptions` ADD `discount_code` text;--> statement-breakpoint
ALTER TABLE `hosting_subscriptions` ADD `discount_ends_at` text;--> statement-breakpoint
ALTER TABLE `hosting_subscriptions` ADD `ended_at` text;--> statement-breakpoint
ALTER TABLE `hosting_subscriptions` ADD `deletion_warned_stage` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `site_domains` ADD `verification_type` text;--> statement-breakpoint
ALTER TABLE `site_domains` ADD `verification_name` text;--> statement-breakpoint
ALTER TABLE `site_domains` ADD `verification_value` text;