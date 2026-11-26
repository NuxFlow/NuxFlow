CREATE TABLE `visitor_push_subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`endpoint` text NOT NULL,
	`p256dh` text NOT NULL,
	`auth` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_visitor_push_site_endpoint` ON `visitor_push_subscriptions` (`site_id`,`endpoint`);--> statement-breakpoint
CREATE INDEX `idx_visitor_push_site` ON `visitor_push_subscriptions` (`site_id`);