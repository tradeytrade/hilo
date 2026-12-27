DROP INDEX `wallets_idx_unique`;--> statement-breakpoint
ALTER TABLE `wallets` ADD `family` text DEFAULT 'evm' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `wallets_family_idx_unique` ON `wallets` (`family`,`idx`);