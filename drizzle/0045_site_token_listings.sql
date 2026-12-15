CREATE TABLE `site_listing_operations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`operation_id` text NOT NULL,
	`site_id` integer NOT NULL,
	`entity_kind` text NOT NULL,
	`external_id` text,
	`token_id` integer,
	`action` text NOT NULL,
	`status` text NOT NULL,
	`message` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `site_listing_operations_operation_unique` ON `site_listing_operations` (`operation_id`);--> statement-breakpoint
CREATE INDEX `site_listing_operations_resource_idx` ON `site_listing_operations` (`site_id`,`entity_kind`,`external_id`);--> statement-breakpoint
CREATE INDEX `site_listing_operations_token_idx` ON `site_listing_operations` (`token_id`);--> statement-breakpoint
CREATE TABLE `site_token_listings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`site_id` integer NOT NULL,
	`site_url` text NOT NULL,
	`entity_kind` text NOT NULL,
	`external_id` text,
	`token_id` integer NOT NULL,
	`token_revision` integer NOT NULL,
	`account_identity_revision` integer NOT NULL,
	`source` text NOT NULL,
	`state` text NOT NULL,
	`reservation_key` text,
	`operation_id` text NOT NULL,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `site_token_listings_operation_unique` ON `site_token_listings` (`operation_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `site_token_listings_reservation_unique` ON `site_token_listings` (`reservation_key`);--> statement-breakpoint
CREATE INDEX `site_token_listings_resource_idx` ON `site_token_listings` (`site_id`,`entity_kind`,`external_id`);--> statement-breakpoint
CREATE INDEX `site_token_listings_token_site_idx` ON `site_token_listings` (`token_id`,`site_id`);