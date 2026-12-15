CREATE TABLE `site_admin_credentials` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`site_id` integer NOT NULL,
	`auth_kind` text NOT NULL,
	`secret_cipher` text NOT NULL,
	`secret_masked` text NOT NULL,
	`scopes` text,
	`status` text DEFAULT 'unverified' NOT NULL,
	`last_verified_at` text,
	`last_error` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `site_admin_credentials_site_unique` ON `site_admin_credentials` (`site_id`);--> statement-breakpoint
CREATE INDEX `site_admin_credentials_status_idx` ON `site_admin_credentials` (`status`);--> statement-breakpoint
CREATE TABLE `site_channel_group_links` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`site_channel_id` integer NOT NULL,
	`token_group_id` integer NOT NULL,
	`match_source` text DEFAULT 'manual' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`confidence` integer DEFAULT 0 NOT NULL,
	`matched_by` text,
	`evidence` text,
	`enabled` integer DEFAULT true NOT NULL,
	`note` text,
	`created_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	FOREIGN KEY (`site_channel_id`) REFERENCES `site_channels`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`token_group_id`) REFERENCES `account_token_groups`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `site_channel_group_links_pair_unique` ON `site_channel_group_links` (`site_channel_id`,`token_group_id`);--> statement-breakpoint
CREATE INDEX `site_channel_group_links_group_idx` ON `site_channel_group_links` (`token_group_id`);--> statement-breakpoint
CREATE INDEX `site_channel_group_links_state_idx` ON `site_channel_group_links` (`status`,`match_source`);--> statement-breakpoint
CREATE TABLE `site_channels` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`site_id` integer NOT NULL,
	`external_id` text NOT NULL,
	`entity_kind` text NOT NULL,
	`name` text NOT NULL,
	`status` text NOT NULL,
	`groups` text DEFAULT '[]' NOT NULL,
	`models` text DEFAULT '[]' NOT NULL,
	`model_count` integer DEFAULT 0 NOT NULL,
	`key_masked` text,
	`billing_mode` text,
	`pricing` text,
	`raw` text,
	`upstream_updated_at` text,
	`sync_state` text DEFAULT 'present' NOT NULL,
	`missing_rounds` integer DEFAULT 0 NOT NULL,
	`first_seen_at` text DEFAULT (datetime('now')) NOT NULL,
	`last_seen_at` text DEFAULT (datetime('now')) NOT NULL,
	`updated_at` text DEFAULT (datetime('now')),
	FOREIGN KEY (`site_id`) REFERENCES `sites`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `site_channels_site_external_unique` ON `site_channels` (`site_id`,`external_id`);--> statement-breakpoint
CREATE INDEX `site_channels_site_state_idx` ON `site_channels` (`site_id`,`sync_state`);--> statement-breakpoint
CREATE INDEX `site_channels_name_idx` ON `site_channels` (`name`);--> statement-breakpoint
DROP INDEX IF EXISTS `sites_platform_url_unique`;--> statement-breakpoint
ALTER TABLE `sites` ADD `role` text DEFAULT 'upstream' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `sites_role_platform_url_unique` ON `sites` (`role`,`platform`,`url`);