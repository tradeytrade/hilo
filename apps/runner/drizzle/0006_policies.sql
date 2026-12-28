CREATE TABLE `policies` (
	`id` text PRIMARY KEY NOT NULL,
	`vault` text NOT NULL,
	`state` text NOT NULL,
	`reason` text,
	`definition` text NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `policy_spends` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`policy_id` text NOT NULL,
	`token` text NOT NULL,
	`amount` text NOT NULL,
	`at` integer NOT NULL
);
