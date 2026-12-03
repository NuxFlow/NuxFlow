ALTER TABLE `appointments` ADD `second_reminder_sent_at` text;--> statement-breakpoint
ALTER TABLE `content_items` ADD `event_reminder_hours` integer;--> statement-breakpoint
ALTER TABLE `content_items` ADD `event_second_reminder_hours` integer;--> statement-breakpoint
ALTER TABLE `event_rsvps` ADD `second_reminder_sent_at` text;