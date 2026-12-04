CREATE TABLE `content_presence` (
	`item_id` text NOT NULL,
	`site_id` text NOT NULL,
	`user_id` text NOT NULL,
	`seen_at` text NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `content_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_content_presence_item_user` ON `content_presence` (`item_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `idx_content_presence_site_seen` ON `content_presence` (`site_id`,`seen_at`);