CREATE TABLE `policies` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`vault` text NOT NULL,
	`state` text NOT NULL,
	`reason` text,
	`definition` text NOT NULL,
	`started_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`warned` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `policy_spends` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`policy_id` text NOT NULL,
	`chain` text NOT NULL,
	`token` text NOT NULL,
	`amount` text NOT NULL,
	`micro_usd` text,
	`at` integer NOT NULL
);
