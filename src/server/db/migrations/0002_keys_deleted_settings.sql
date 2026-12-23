CREATE TABLE `settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`download_speed_limit` integer,
	CONSTRAINT "settings_single_row" CHECK("settings"."id" = 1)
);
--> statement-breakpoint
-- Keys are deleted now, not revoked: rows revoked before this release go, which also frees
-- their names for the unique index below. Jobs keep their creator's name and key id.
DELETE FROM `api_keys` WHERE `revoked_at` IS NOT NULL;--> statement-breakpoint
DROP INDEX `api_keys_active_name`;--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_name_unique` ON `api_keys` (`name`);--> statement-breakpoint
ALTER TABLE `api_keys` DROP COLUMN `revoked_at`;