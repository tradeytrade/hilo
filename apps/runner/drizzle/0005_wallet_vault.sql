DROP INDEX `wallets_family_idx_unique`;--> statement-breakpoint
ALTER TABLE `wallets` ADD `vault` text DEFAULT 'development' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `wallets_vault_family_idx_unique` ON `wallets` (`vault`,`family`,`idx`);