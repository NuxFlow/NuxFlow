ALTER TABLE `content_revisions` ADD `kind` text DEFAULT 'milestone' NOT NULL;--> statement-breakpoint
ALTER TABLE `content_revisions` ADD `snapshot` text;