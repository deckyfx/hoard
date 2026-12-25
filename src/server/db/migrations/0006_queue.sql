ALTER TABLE `jobs` ADD `queue_position` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `settings` ADD `simultaneous_downloads` integer DEFAULT 3 NOT NULL;--> statement-breakpoint
-- Jobs already there queue in the order they were added.
UPDATE `jobs` SET `queue_position` = `seq`;
