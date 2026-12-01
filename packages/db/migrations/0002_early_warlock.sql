ALTER TABLE `consent_logs` ADD `consent_id` text;--> statement-breakpoint
ALTER TABLE `consent_logs` ADD `policy_version` text;--> statement-breakpoint
CREATE INDEX `idx_consent_logs_site_consent_id` ON `consent_logs` (`site_id`,`consent_id`);