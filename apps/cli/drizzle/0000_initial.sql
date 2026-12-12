CREATE TABLE `decision_responses` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`pull_request_id` integer NOT NULL,
	`head_sha` text NOT NULL,
	`triage_id` integer,
	`decision_id` text NOT NULL,
	`role` text NOT NULL,
	`answer` text NOT NULL,
	`github_thread_id` text,
	`user_login` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`pull_request_id`) REFERENCES `pull_requests`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `decision_responses_unique` ON `decision_responses` (`pull_request_id`,`triage_id`,`decision_id`,`role`,`user_login`);--> statement-breakpoint
CREATE TABLE `diffs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`pull_request_id` integer NOT NULL,
	`head_sha` text NOT NULL,
	`base_sha` text,
	`content` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`pull_request_id`) REFERENCES `pull_requests`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `diffs_pr_head` ON `diffs` (`pull_request_id`,`head_sha`);--> statement-breakpoint
CREATE TABLE `draft_comments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`pull_request_id` integer NOT NULL,
	`user_login` text NOT NULL,
	`head_sha` text NOT NULL,
	`path` text NOT NULL,
	`side` text NOT NULL,
	`line` integer NOT NULL,
	`start_line` integer,
	`body` text NOT NULL,
	`in_reply_to_thread_id` text,
	`lines` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`pull_request_id`) REFERENCES `pull_requests`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `draft_comments_pr_user` ON `draft_comments` (`pull_request_id`,`user_login`);--> statement-breakpoint
CREATE TABLE `inbox_entries` (
	`user_login` text NOT NULL,
	`pull_request_id` integer NOT NULL,
	`authored` integer NOT NULL,
	`review_requested` integer NOT NULL,
	`assigned` integer NOT NULL,
	`reviewed` integer DEFAULT false NOT NULL,
	PRIMARY KEY(`user_login`, `pull_request_id`),
	FOREIGN KEY (`pull_request_id`) REFERENCES `pull_requests`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `prefs` (
	`user_login` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`user_login`, `key`)
);
--> statement-breakpoint
CREATE TABLE `pull_requests` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`repo_id` integer NOT NULL,
	`number` integer NOT NULL,
	`node_id` text,
	`title` text NOT NULL,
	`url` text NOT NULL,
	`author` text NOT NULL,
	`state` text NOT NULL,
	`is_draft` integer DEFAULT false NOT NULL,
	`head_ref` text NOT NULL,
	`head_sha` text NOT NULL,
	`base_ref` text NOT NULL,
	`labels` text NOT NULL,
	`assignees` text NOT NULL,
	`check_summary` text NOT NULL,
	`review_summary` text NOT NULL,
	`unresolved_threads` integer DEFAULT 0 NOT NULL,
	`mergeable` text DEFAULT 'unknown' NOT NULL,
	`github_updated_at` integer NOT NULL,
	`synced_at` integer NOT NULL,
	FOREIGN KEY (`repo_id`) REFERENCES `repos`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pull_requests_repo_number` ON `pull_requests` (`repo_id`,`number`);--> statement-breakpoint
CREATE INDEX `pull_requests_state` ON `pull_requests` (`state`);--> statement-breakpoint
CREATE TABLE `repos` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`node_id` text,
	`owner` text NOT NULL,
	`name` text NOT NULL,
	`auto_triage` integer,
	`clone_path` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `repos_owner_name` ON `repos` (`owner`,`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `repos_node_id` ON `repos` (`node_id`);--> statement-breakpoint
CREATE TABLE `review_marks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`pull_request_id` integer NOT NULL,
	`user_login` text NOT NULL,
	`last_reviewed_sha` text,
	`viewed_steps_triage_id` integer,
	`viewed_steps` text NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`pull_request_id`) REFERENCES `pull_requests`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `review_marks_pr_user` ON `review_marks` (`pull_request_id`,`user_login`);--> statement-breakpoint
CREATE TABLE `saved_views` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_login` text NOT NULL,
	`name` text NOT NULL,
	`filters` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `saved_views_user_name` ON `saved_views` (`user_login`,`name`);--> statement-breakpoint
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
CREATE TABLE `triage_runs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`pull_request_id` integer NOT NULL,
	`head_sha` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`requested_by` text NOT NULL,
	`trigger` text DEFAULT 'asked' NOT NULL,
	`provider` text NOT NULL,
	`model` text,
	`effort` text,
	`skill_version` text,
	`repair_rounds` integer DEFAULT 0 NOT NULL,
	`usage` text,
	`error` text,
	`failure_kind` text,
	`notes` text DEFAULT '[]' NOT NULL,
	`timings` text,
	`queued_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	FOREIGN KEY (`pull_request_id`) REFERENCES `pull_requests`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `triage_runs_pr_head` ON `triage_runs` (`pull_request_id`,`head_sha`);--> statement-breakpoint
CREATE INDEX `triage_runs_status` ON `triage_runs` (`status`);--> statement-breakpoint
CREATE TABLE `triages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`pull_request_id` integer NOT NULL,
	`head_sha` text NOT NULL,
	`run_id` integer,
	`diff_id` integer NOT NULL,
	`schema_version` integer NOT NULL,
	`content` text NOT NULL,
	`tier` text NOT NULL,
	`headline` text NOT NULL,
	`files_must_read` integer NOT NULL,
	`files_worth_a_look` integer NOT NULL,
	`files_skim_or_skip` integer NOT NULL,
	`decision_count` integer NOT NULL,
	`has_walkthrough` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`pull_request_id`) REFERENCES `pull_requests`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `triage_runs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`diff_id`) REFERENCES `diffs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `triages_pr_head` ON `triages` (`pull_request_id`,`head_sha`);