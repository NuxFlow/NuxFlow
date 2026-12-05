CREATE TABLE `outbound_links` (
	`id` text PRIMARY KEY NOT NULL,
	`site_id` text NOT NULL,
	`url` text NOT NULL,
	`status_code` integer,
	`error` text,
	`failures` integer DEFAULT 0 NOT NULL,
	`checked_at` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_outbound_links_site_url` ON `outbound_links` (`site_id`,`url`);--> statement-breakpoint
CREATE INDEX `idx_outbound_links_checked` ON `outbound_links` (`checked_at`);