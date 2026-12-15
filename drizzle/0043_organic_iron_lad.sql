DROP INDEX `site_channels_site_external_unique`;--> statement-breakpoint
ALTER TABLE `site_channels` ADD `platform` text;--> statement-breakpoint
ALTER TABLE `site_channels` ADD `account_type` text;--> statement-breakpoint
ALTER TABLE `site_channels` ADD `schedulable` integer;--> statement-breakpoint
ALTER TABLE `site_channels` ADD `concurrency` integer;--> statement-breakpoint
ALTER TABLE `site_channels` ADD `priority` integer;--> statement-breakpoint
ALTER TABLE `site_channels` ADD `rate_multiplier` real;--> statement-breakpoint
ALTER TABLE `site_channels` ADD `cooldown_until` text;--> statement-breakpoint
ALTER TABLE `site_channels` ADD `last_used_at` text;--> statement-breakpoint
ALTER TABLE `site_channels` ADD `models_fetched_at` text;--> statement-breakpoint
ALTER TABLE `site_channels` ADD `models_attempted_at` text;--> statement-breakpoint
ALTER TABLE `site_channels` ADD `models_error` text;--> statement-breakpoint
ALTER TABLE `site_channels` ADD `models_failed_rounds` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `site_channels_site_entity_external_unique` ON `site_channels` (`site_id`,`entity_kind`,`external_id`);--> statement-breakpoint
-- 一次性迁移：sub2api 旧快照是按「渠道/定价对象」抓的，与账号 id 空间冲突且口径作废（D19/D20），本地清空重来。
DELETE FROM `site_channel_group_links` WHERE `site_channel_id` IN (SELECT `id` FROM `site_channels` WHERE `entity_kind` = 'account-type');--> statement-breakpoint
DELETE FROM `site_channels` WHERE `entity_kind` = 'account-type';
