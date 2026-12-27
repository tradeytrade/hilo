CREATE TABLE `spend_ledger` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`tx_id` text NOT NULL,
	`wallet_address` text NOT NULL,
	`chain_id` integer NOT NULL,
	`token` text NOT NULL,
	`amount` text NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text,
	`step_key` text,
	`seq` integer NOT NULL,
	`purpose` text NOT NULL,
	`chain_key` text NOT NULL,
	`chain_id` integer NOT NULL,
	`wallet_id` text NOT NULL,
	`from_address` text NOT NULL,
	`to_address` text NOT NULL,
	`nonce` integer NOT NULL,
	`hash` text NOT NULL,
	`raw` text NOT NULL,
	`fields` text NOT NULL,
	`summary` text NOT NULL,
	`state` text NOT NULL,
	`replaces` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `transactions_hash_unique` ON `transactions` (`hash`);