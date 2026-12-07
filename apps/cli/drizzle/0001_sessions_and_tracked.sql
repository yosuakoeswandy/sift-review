CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_login` text NOT NULL,
	`avatar_url` text,
	`access_token` text NOT NULL,
	`access_expires_at` integer,
	`refresh_token` text,
	`refresh_expires_at` integer,
	`created_at` integer NOT NULL,
	`last_used_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sessions_user` ON `sessions` (`user_login`);--> statement-breakpoint
CREATE TABLE `tracked_repos` (
	`user_login` text NOT NULL,
	`repo_id` integer NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`user_login`, `repo_id`),
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
-- Added repositories become per person. Until now they belonged to whoever
-- used Sift: every login with an inbox or settings keeps them.
INSERT INTO `tracked_repos` (`user_login`, `repo_id`, `created_at`)
SELECT `people`.`user_login`, `repos`.`id`, CAST(strftime('%s', 'now') AS integer) * 1000
FROM `repos`, (SELECT `user_login` FROM `inbox_entries` UNION SELECT `user_login` FROM `prefs`) AS `people`
WHERE `repos`.`tracked` = 1;--> statement-breakpoint
ALTER TABLE `repos` DROP COLUMN `tracked`;