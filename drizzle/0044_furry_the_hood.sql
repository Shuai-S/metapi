CREATE TABLE `customer_balance_site_states` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`site_id` integer NOT NULL,
	`last_synced_at` text,
	`last_error` text,
	`consecutive_failures` integer DEFAULT 0 NOT NULL,
	`updated_at` text DEFAULT (datetime('now')),
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `customer_balance_site_states_site_unique` ON `customer_balance_site_states` (`site_id`);--> statement-breakpoint
CREATE INDEX `customer_balance_site_states_last_synced_at_idx` ON `customer_balance_site_states` (`last_synced_at`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_customer_balance_snapshots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`site_account_id` integer,
	`site_id` integer NOT NULL,
	`platform` text NOT NULL,
	`total_users` integer DEFAULT 0 NOT NULL,
	`active_users` integer DEFAULT 0 NOT NULL,
	`total_balance` real DEFAULT 0 NOT NULL,
	`low_balance_users` integer DEFAULT 0 NOT NULL,
	`negative_balance_users` integer DEFAULT 0 NOT NULL,
	`zero_balance_users` integer DEFAULT 0 NOT NULL,
	`raw_payload` text,
	`created_at` text DEFAULT (datetime('now')),
	FOREIGN KEY (`site_account_id`) REFERENCES `customer_balance_site_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_customer_balance_snapshots`("id", "site_account_id", "site_id", "platform", "total_users", "active_users", "total_balance", "low_balance_users", "negative_balance_users", "zero_balance_users", "raw_payload", "created_at") SELECT "id", "site_account_id", "site_id", "platform", "total_users", "active_users", "total_balance", "low_balance_users", "negative_balance_users", "zero_balance_users", "raw_payload", "created_at" FROM `customer_balance_snapshots`;--> statement-breakpoint
DROP TABLE `customer_balance_snapshots`;--> statement-breakpoint
ALTER TABLE `__new_customer_balance_snapshots` RENAME TO `customer_balance_snapshots`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `customer_balance_snapshots_site_created_at_idx` ON `customer_balance_snapshots` (`site_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `customer_balance_snapshots_account_created_at_idx` ON `customer_balance_snapshots` (`site_account_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `site_admin_credentials` ADD `capabilities` text;--> statement-breakpoint
ALTER TABLE `site_admin_credentials` ADD `capability_checked_at` text;