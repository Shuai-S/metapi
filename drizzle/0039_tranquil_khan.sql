CREATE TABLE `account_token_groups` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_id` integer NOT NULL,
	`site_id` integer NOT NULL,
	`group_value` text NOT NULL,
	`upstream_group_id` text,
	`name` text NOT NULL,
	`description` text,
	`rate_multiplier` real,
	`status` text DEFAULT 'active' NOT NULL,
	`origin` text DEFAULT 'upstream' NOT NULL,
	`missing_rounds` integer DEFAULT 0 NOT NULL,
	`first_seen_at` text DEFAULT (datetime('now')) NOT NULL,
	`last_seen_at` text DEFAULT (datetime('now')) NOT NULL,
	`last_refresh_at` text,
	`provision_state` text DEFAULT 'none' NOT NULL,
	`provision_token_id` integer,
	`provisioned_at` text,
	`provision_attempts` integer DEFAULT 0 NOT NULL,
	`provision_next_retry_at` text,
	`provision_error` text,
	`created_at` text DEFAULT (datetime('now')),
	`updated_at` text DEFAULT (datetime('now')),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_token_groups_account_group_unique` ON `account_token_groups` (`account_id`,`group_value`);--> statement-breakpoint
CREATE INDEX `account_token_groups_account_status_idx` ON `account_token_groups` (`account_id`,`status`);--> statement-breakpoint
CREATE INDEX `account_token_groups_provision_state_idx` ON `account_token_groups` (`account_id`,`provision_state`);--> statement-breakpoint
ALTER TABLE `account_tokens` ADD `group_ref_id` integer REFERENCES account_token_groups(id);--> statement-breakpoint
ALTER TABLE `account_tokens` ADD `binding_status` text DEFAULT 'unbound' NOT NULL;--> statement-breakpoint
CREATE INDEX `account_tokens_account_group_ref_idx` ON `account_tokens` (`account_id`,`group_ref_id`);--> statement-breakpoint
CREATE INDEX `account_tokens_binding_status_idx` ON `account_tokens` (`binding_status`);