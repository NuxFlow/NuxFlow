ALTER TABLE `membership_tiers` ADD `allow_promotion_codes` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `membership_tiers` ADD `trial_period_days` integer;--> statement-breakpoint
ALTER TABLE `orders` ADD `notes` text;