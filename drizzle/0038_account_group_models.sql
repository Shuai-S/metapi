CREATE TABLE `account_group_models` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_id` integer NOT NULL,
	`site_id` integer NOT NULL,
	`group_value` text NOT NULL,
	`models` text DEFAULT '[]' NOT NULL,
	`model_count` integer DEFAULT 0 NOT NULL,
	`source` text DEFAULT 'pricing' NOT NULL,
	`status` text DEFAULT 'ready' NOT NULL,
	`error_message` text,
	`fetched_at` text,
	`updated_at` text DEFAULT (datetime('now')),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_group_models_account_group_unique` ON `account_group_models` (`account_id`,`group_value`);--> statement-breakpoint
CREATE INDEX `account_group_models_account_id_idx` ON `account_group_models` (`account_id`);--> statement-breakpoint
CREATE INDEX `account_group_models_fetched_at_idx` ON `account_group_models` (`fetched_at`);