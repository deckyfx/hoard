CREATE TABLE `categories` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`name` text NOT NULL,
	`icon` text NOT NULL,
	`extensions` text NOT NULL,
	`folder` text NOT NULL,
	`built_in` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `categories_id_unique` ON `categories` (`id`);--> statement-breakpoint
ALTER TABLE `jobs` ADD `category` text DEFAULT 'other' NOT NULL;--> statement-breakpoint
ALTER TABLE `jobs` ADD `category_chosen` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `jobs` ADD `folder` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `settings` ADD `sort_into_folders` integer DEFAULT true NOT NULL;--> statement-breakpoint
INSERT INTO `categories` (`id`, `name`, `icon`, `extensions`, `folder`, `built_in`) VALUES
	('video', 'Video', 'video', '["mkv","mp4","m4v","mov","avi","webm","wmv","flv","mpg","mpeg","ts","3gp","ogv"]', 'Video', true),
	('music', 'Music', 'music', '["mp3","flac","wav","ogg","oga","opus","m4a","aac","wma","aiff","mka"]', 'Music', true),
	('images', 'Images', 'image', '["png","jpg","jpeg","gif","webp","avif","svg","bmp","tif","tiff","heic","psd"]', 'Images', true),
	('documents', 'Documents', 'document', '["pdf","txt","md","doc","docx","odt","rtf","epub","mobi","xls","xlsx","ods","csv","ppt","pptx","odp"]', 'Documents', true),
	('compressed', 'Compressed', 'archive', '["zip","rar","7z","tar","gz","tgz","bz2","xz","zst","lz","lzma","cab","iso","img","dmg","vhd","vhdx","qcow2","vmdk"]', 'Compressed', true),
	('programs', 'Programs', 'program', '["exe","msi","app","bat","sh","run","bin","appimage","deb","rpm","apk","pkg","snap","flatpak","jar","whl","crx","xpi"]', 'Programs', true),
	('other', 'Other', 'file', '[]', 'Other', true);--> statement-breakpoint
-- Downloads already there get the category their file's name says; their files stay where they are.
UPDATE `jobs` SET `category` = coalesce(
	(SELECT `c`.`id` FROM `categories` AS `c`, json_each(`c`.`extensions`) AS `e`
		WHERE lower(`jobs`.`file_name`) LIKE '%.' || `e`.`value` LIMIT 1),
	CASE WHEN `engine` <> 'ytdlp' THEN 'other'
		WHEN json_extract(`media`, '$.kind') = 'audio' THEN 'music'
		ELSE 'video' END
);
