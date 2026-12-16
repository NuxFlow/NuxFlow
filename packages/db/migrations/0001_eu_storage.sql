ALTER TABLE `hosting_plans` ADD `allow_eu_storage` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `hosting_subscriptions` ADD `data_location` text;