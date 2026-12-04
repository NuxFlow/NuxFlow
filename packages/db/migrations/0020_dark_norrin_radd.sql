ALTER TABLE `content_items` ADD `unpublish_at` text;--> statement-breakpoint
CREATE INDEX `idx_content_items_unpublish` ON `content_items` (`unpublish_at`) WHERE unpublish_at is not null;