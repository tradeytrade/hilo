ALTER TABLE `spend_ledger` ADD `network` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `spend_ledger` SET `network` = CAST(`chain_id` AS TEXT);
