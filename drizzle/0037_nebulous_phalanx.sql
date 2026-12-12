ALTER TABLE `accounts` ADD `credential_mode` text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
CREATE INDEX `accounts_credential_mode_idx` ON `accounts` (`credential_mode`);