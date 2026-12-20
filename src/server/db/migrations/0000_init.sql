CREATE TABLE `api_keys` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`hash` text NOT NULL,
	`scopes` text NOT NULL,
	`created_at` text NOT NULL,
	`revoked_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_hash_unique` ON `api_keys` (`hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `api_keys_active_name` ON `api_keys` (`name`) WHERE "api_keys"."revoked_at" is null;--> statement-breakpoint
CREATE TABLE `jobs` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`url` text NOT NULL,
	`file_name` text,
	`state` text NOT NULL,
	`tags` text NOT NULL,
	`size_bytes` integer,
	`done_bytes` integer NOT NULL,
	`speed_bps` integer NOT NULL,
	`error` text,
	`created_at` text NOT NULL,
	`referer` text,
	`user_agent` text,
	`cookies` blob
);
--> statement-breakpoint
CREATE UNIQUE INDEX `jobs_id_unique` ON `jobs` (`id`);