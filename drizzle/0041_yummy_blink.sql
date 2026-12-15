CREATE TABLE `account_token_sync_states` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`account_id` integer NOT NULL,
	`status` text DEFAULT 'never' NOT NULL,
	`reason` text,
	`message` text,
	`token_total` integer DEFAULT 0 NOT NULL,
	`masked_pending` integer DEFAULT 0 NOT NULL,
	`synced_at` text,
	`updated_at` text DEFAULT (datetime('now')),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_token_sync_states_account_unique` ON `account_token_sync_states` (`account_id`);