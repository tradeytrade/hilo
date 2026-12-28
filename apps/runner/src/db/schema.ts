import { VAULT_KINDS } from "@hilo/graph";
import { integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** Key/value settings that are not secret (e.g. whether the backup was verified). */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

/** Public wallet data only. Keys never reach the database. */
export const wallets = sqliteTable(
  "wallets",
  {
    id: text("id").primaryKey(),
    /** The seed it is derived from (ADR-0028). */
    vault: text("vault", { enum: [...VAULT_KINDS] })
      .notNull()
      .default("development"),
    /** evm: m/44'/60'/0'/0/idx; solana: m/44'/501'/idx'/0' (ADR-0022). Indexes count per vault and family. */
    family: text("family", { enum: ["evm", "solana"] })
      .notNull()
      .default("evm"),
    index: integer("idx").notNull(),
    address: text("address").notNull().unique(),
    label: text("label").notNull(),
    createdAt: integer("created_at").notNull(),
    /** When it was removed from Hilo (ADR-0025). Kept, so its index is never used again. */
    archivedAt: integer("archived_at"),
  },
  (table) => [
    uniqueIndex("wallets_vault_family_idx_unique").on(table.vault, table.family, table.index),
  ],
);

export const scripts = sqliteTable("scripts", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  graph: text("graph").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

/** One row per run: the journal's run record (ADR-0009). */
export const runs = sqliteTable("runs", {
  id: text("id").primaryKey(),
  scriptId: text("script_id").notNull(),
  scriptName: text("script_name").notNull(),
  record: text("record").notNull(),
  status: text("status"),
  startedAt: integer("started_at").notNull(),
  finishedAt: integer("finished_at"),
});

/** One row per step: inputs as first resolved, and the result once completed. */
export const steps = sqliteTable(
  "steps",
  {
    runId: text("run_id").notNull(),
    stepKey: text("step_key").notNull(),
    record: text("record").notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.stepKey] })],
);

/**
 * The transaction write-ahead journal (ADR-0009, ADR-0013). A row is written, durably, right after
 * signing and before broadcasting, so a crash can only ever re-send these exact bytes.
 */
export const transactions = sqliteTable("transactions", {
  id: text("id").primaryKey(),
  /** The run and step that asked for it, and its position within the step (a swap has two). */
  runId: text("run_id"),
  stepKey: text("step_key"),
  seq: integer("seq").notNull(),
  purpose: text("purpose").notNull(),
  chainKey: text("chain_key").notNull(),
  chainId: integer("chain_id").notNull(),
  walletId: text("wallet_id").notNull(),
  fromAddress: text("from_address").notNull(),
  toAddress: text("to_address").notNull(),
  nonce: integer("nonce").notNull(),
  hash: text("hash").notNull().unique(),
  /** The signed bytes: public once broadcast, and the only thing a resume may send. */
  raw: text("raw").notNull(),
  /** Unsigned fields as JSON (bigints as strings), for speed-up, cancel and the history. */
  fields: text("fields").notNull(),
  /** What the user confirmed, as JSON, for the history. */
  summary: text("summary").notNull(),
  state: text("state").notNull(),
  /** The transaction this one replaces (Speed up / Cancel). */
  replaces: text("replaces"),
  createdAt: integer("created_at").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

/** Amounts spent, per wallet and token, for the rolling 24-hour limit. */
export const spendLedger = sqliteTable("spend_ledger", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  txId: text("tx_id").notNull(),
  walletAddress: text("wallet_address").notNull(),
  /** The EVM chain ID, or 0 on Solana (see `network`). */
  chainId: integer("chain_id").notNull(),
  /**
   * What limits are counted per: the EVM chain ID as text, or the Solana network's key. EVM
   * addresses are stored lowercase; Solana's base58 keeps its case.
   */
  network: text("network").notNull().default(""),
  token: text("token").notNull(),
  /** bigint as a decimal string (ADR-0006). */
  amount: text("amount").notNull(),
  at: integer("at").notNull(),
});

/**
 * What may be signed without asking (ADR-0028 §C): the grants of schedules, and the owner's rules.
 * Never a key: those are in the keystore's memory only, so after a restart every one is paused.
 */
export const policies = sqliteTable("policies", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["schedule", "rule"] }).notNull(),
  vault: text("vault", { enum: [...VAULT_KINDS] }).notNull(),
  state: text("state", { enum: ["active", "paused", "expired"] }).notNull(),
  /** Why it is paused. */
  reason: text("reason"),
  /** What it allows, as JSON (bigints as decimal strings). */
  definition: text("definition").notNull(),
  startedAt: integer("started_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
  /** How many warnings of its expiry were sent. */
  warned: integer("warned").notNull().default(0),
});

/** What was signed under each policy: its caps count from here, so a restart resets nothing. */
export const policySpends = sqliteTable("policy_spends", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  policyId: text("policy_id").notNull(),
  chain: text("chain").notNull(),
  /** `native`, or a token address (lowercase on EVM) or mint. */
  token: text("token").notNull(),
  amount: text("amount").notNull(),
  /** What its whole transaction was worth, in millionths of a dollar, where a cap counts them. */
  microUsd: text("micro_usd"),
  at: integer("at").notNull(),
});
