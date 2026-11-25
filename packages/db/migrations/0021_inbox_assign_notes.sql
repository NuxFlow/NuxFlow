ALTER TABLE `email_messages` ADD `assigned_to_user_id` text REFERENCES users(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `email_messages` ADD `notes` text;