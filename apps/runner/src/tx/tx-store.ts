import { and, asc, desc, eq, gt, max, ne, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { findChain, type SolanaAddress, type SolanaChainKey } from "@hilo/graph";
import type { Address, Hex } from "viem";
import type { HiloDatabase } from "../db/database";
import { spendLedger, transactions } from "../db/schema";
import { ledgerText, networkId, type LedgerNetwork } from "./ledger-network";

/**
 * signed → broadcast → confirmed | failed (mined, reverted) | replaced (another tx took the nonce) |
 * cancelled (our 0 ETH replacement landed). refused: the node rejected it, so it never existed.
 *
 * Solana (ADR-0022 §4): expired (its blockhash passed without it landing, so it never can);
 * stopping (Cancel: Hilo stopped re-sending it, and it ends as cancelled once it expires).
 */
export type TxState =
  | "signed"
  | "broadcast"
  | "confirmed"
  | "failed"
  | "replaced"
  | "cancelled"
  | "refused"
  | "expired"
  | "stopping";

export type TxPurpose =
  | "transfer"
  | "approve"
  | "revoke"
  | "swap"
  | "speed-up"
  | "cancel"
  // Solana tokens (ADR-0023)
  | "create-token"
  | "create-config"
  | "mint-to"
  | "set-authority"
  | "graduate"
  // Removing a wallet (ADR-0025)
  | "close-accounts";

/** The unsigned fields of a journaled transaction (bigints as decimal strings). */
export interface StoredFields {
  readonly to: Address;
  readonly value: string;
  readonly data: Hex;
  readonly gas: string;
  readonly maxFeePerGas: string;
  readonly maxPriorityFeePerGas: string;
  /** The most it should pay for its data (the OP Stack). Absent where there is no such fee. */
  readonly dataFee?: string;
}

/** The fields of a journaled Solana transaction (bigints as decimal strings). */
export interface SolanaStoredFields {
  /** SHA-256 of the message with its blockhash blanked: what the confirmation bound. */
  readonly digest: string;
  readonly blockhash: string;
  /** After this block height the transaction can never land. */
  readonly lastValidBlockHeight: string;
  readonly computeUnitLimit: string;
  /** Micro-lamports per compute unit. */
  readonly computeUnitPrice: string;
  /** The most the network can charge, in lamports: base fee plus priority fee. */
  readonly maxFee: string;
}

export interface Spend {
  /** `native` or the token's address. */
  readonly token: string;
  readonly amount: bigint;
}

interface TxRowBase {
  readonly id: string;
  readonly runId: string | null;
  readonly stepKey: string | null;
  readonly seq: number;
  readonly purpose: TxPurpose;
  readonly chainKey: string;
  readonly walletId: string;
  readonly summary: TxSummary;
  readonly state: TxState;
  readonly replaces: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface EvmTxRow extends TxRowBase {
  readonly family: "evm";
  readonly chainId: number;
  readonly from: Address;
  readonly to: Address;
  readonly nonce: number;
  readonly hash: Hex;
  readonly raw: Hex;
  readonly fields: StoredFields;
}

export interface SolanaTxRow extends TxRowBase {
  readonly family: "solana";
  readonly chainKey: SolanaChainKey;
  readonly from: SolanaAddress;
  /** Who receives, for the history (a program for a swap). */
  readonly to: string;
  /** The transaction's signature, base58: its ID on Solana. */
  readonly hash: string;
  /** The signed wire transaction, base64. */
  readonly raw: string;
  readonly fields: SolanaStoredFields;
}

export type TxRow = EvmTxRow | SolanaTxRow;

/** An EVM row, or an error: for the EVM pipeline, which never touches Solana rows. */
export function evmTx(row: TxRow): EvmTxRow {
  if (row.family !== "evm") {
    throw new Error(`Transaction ${row.id} is a Solana transaction.`);
  }
  return row;
}

export function solanaTx(row: TxRow): SolanaTxRow {
  if (row.family !== "solana") {
    throw new Error(`Transaction ${row.id} is an EVM transaction.`);
  }
  return row;
}

/** What the user confirmed, kept for the history. */
export interface TxSummary {
  readonly title: string;
  readonly lines: readonly (readonly [string, string])[];
  /** Free-form facts a step needs after a resume (e.g. a balance before a swap). */
  readonly meta?: Readonly<Record<string, string>>;
}

type Row = typeof transactions.$inferSelect;

function fromRow(row: Row): TxRow {
  const base: TxRowBase = {
    id: row.id,
    runId: row.runId,
    stepKey: row.stepKey,
    seq: row.seq,
    purpose: row.purpose as TxPurpose,
    chainKey: row.chainKey,
    walletId: row.walletId,
    summary: JSON.parse(row.summary) as TxSummary,
    state: row.state as TxState,
    replaces: row.replaces,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (findChain(row.chainKey)?.family === "solana") {
    return {
      ...base,
      family: "solana",
      chainKey: row.chainKey as SolanaChainKey,
      from: row.fromAddress as SolanaAddress,
      to: row.toAddress,
      hash: row.hash,
      raw: row.raw,
      fields: JSON.parse(row.fields) as SolanaStoredFields,
    };
  }
  return {
    ...base,
    family: "evm",
    chainId: row.chainId,
    from: row.fromAddress as Address,
    to: row.toAddress as Address,
    nonce: row.nonce,
    hash: row.hash as Hex,
    raw: row.raw as Hex,
    fields: JSON.parse(row.fields) as StoredFields,
  };
}

export interface NewSolanaTx {
  readonly family: "solana";
  readonly runId: string | undefined;
  readonly stepKey: string | undefined;
  readonly seq: number;
  readonly purpose: TxPurpose;
  readonly chainKey: SolanaChainKey;
  readonly walletId: string;
  readonly from: SolanaAddress;
  readonly to: string;
  readonly hash: string;
  readonly raw: string;
  readonly fields: SolanaStoredFields;
  readonly summary: TxSummary;
  readonly replaces: string | undefined;
  /** Counted toward the 24-hour limits, in the same database transaction. */
  readonly spends: readonly Spend[];
}

export interface NewTx {
  readonly family?: "evm";
  readonly runId: string | undefined;
  readonly stepKey: string | undefined;
  readonly seq: number;
  readonly purpose: TxPurpose;
  readonly chainKey: string;
  readonly chainId: number;
  readonly walletId: string;
  readonly from: Address;
  readonly nonce: number;
  readonly hash: Hex;
  readonly raw: Hex;
  readonly fields: StoredFields;
  readonly summary: TxSummary;
  readonly replaces: string | undefined;
  /** Counted toward the 24-hour limits, in the same database transaction. */
  readonly spends: readonly Spend[];
}

/**
 * The transaction journal. Every write is synchronous on a database opened with `synchronous =
 * FULL`, so once a method returns, the row survives a crash.
 */
export class TxStore {
  constructor(
    private readonly db: HiloDatabase,
    private readonly now: () => number = Date.now,
  ) {}

  /** Journals a signed transaction (state `signed`) and its spends, before it is broadcast. */
  recordSigned(tx: NewTx): EvmTxRow;
  recordSigned(tx: NewSolanaTx): SolanaTxRow;
  recordSigned(tx: NewTx | NewSolanaTx): TxRow {
    const solana = tx.family === "solana";
    const network: LedgerNetwork = solana ? tx.chainKey : tx.chainId;
    const id = randomUUID();
    const at = this.now();
    this.db.transaction((t) => {
      // Signing the same fields at a nonce the network refused gives the same bytes: that row
      // described a transaction that never existed, and this one takes its place.
      const earlier = t.select().from(transactions).where(eq(transactions.hash, tx.hash)).get();
      if (earlier !== undefined) {
        if (earlier.state !== "refused") {
          throw new Error("This exact transaction was already signed and sent.");
        }
        t.delete(spendLedger).where(eq(spendLedger.txId, earlier.id)).run();
        t.delete(transactions).where(eq(transactions.id, earlier.id)).run();
      }
      t.insert(transactions)
        .values({
          id,
          runId: tx.runId ?? null,
          stepKey: tx.stepKey ?? null,
          seq: tx.seq,
          purpose: tx.purpose,
          chainKey: tx.chainKey,
          chainId: solana ? 0 : tx.chainId,
          walletId: tx.walletId,
          fromAddress: tx.from,
          toAddress: solana ? tx.to : tx.fields.to,
          nonce: solana ? 0 : tx.nonce,
          hash: tx.hash,
          raw: tx.raw,
          fields: JSON.stringify(tx.fields),
          summary: JSON.stringify(tx.summary),
          state: "signed",
          replaces: tx.replaces ?? null,
          createdAt: at,
          updatedAt: at,
        })
        .run();
      for (const spend of tx.spends) {
        t.insert(spendLedger)
          .values({
            txId: id,
            walletAddress: ledgerText(network, tx.from),
            chainId: solana ? 0 : tx.chainId,
            network: networkId(network),
            token: ledgerText(network, spend.token),
            amount: spend.amount.toString(),
            at,
          })
          .run();
      }
    });
    return this.require(id);
  }

  /** Journals several at once: after a crash either all of them are there or none. */
  recordAll(txs: readonly NewSolanaTx[]): SolanaTxRow[] {
    return this.db.transaction(() => txs.map((tx) => this.recordSigned(tx)));
  }

  /** The transactions of a bundle that were signed last, in order. Refused and expired ones: none. */
  ofBundle(runId: string, key: string): SolanaTxRow[] {
    return this.db
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.runId, runId),
          sql`json_extract(${transactions.summary}, '$.meta.bundle') = ${key}`,
          ne(transactions.state, "refused"),
          ne(transactions.state, "expired"),
        ),
      )
      .all()
      .map((row) => solanaTx(fromRow(row)))
      .sort((a, b) => Number(a.summary.meta?.bundleAt) - Number(b.summary.meta?.bundleAt));
  }

  setState(id: string, state: TxState): void {
    this.db.transaction((t) => {
      t.update(transactions)
        .set({ state, updatedAt: this.now() })
        .where(eq(transactions.id, id))
        .run();
      if (state === "refused" || state === "expired") {
        // Never accepted by the network, or dead before it landed, so nothing was spent.
        t.delete(spendLedger).where(eq(spendLedger.txId, id)).run();
      }
    });
  }

  /**
   * A Cancel landed in place of this family: nothing it meant to send left the wallet, so it no
   * longer counts toward the limits. (A transaction that reverted still counts: conservative.)
   */
  dropSpends(ids: readonly string[]): void {
    for (const id of ids) {
      this.db.delete(spendLedger).where(eq(spendLedger.txId, id)).run();
    }
  }

  get(id: string): TxRow | undefined {
    const row = this.db.select().from(transactions).where(eq(transactions.id, id)).get();
    return row && fromRow(row);
  }

  require(id: string): TxRow {
    const row = this.get(id);
    if (row === undefined) {
      throw new Error(`Transaction ${id} is not in the journal.`);
    }
    return row;
  }

  /**
   * The first transaction a step sent at this position, if any (not its replacements). One the
   * network refused never existed, and an expired Solana one can never land, so after either the
   * step may sign again.
   */
  forStep(runId: string, stepKey: string, seq: number): TxRow | undefined {
    const row = this.db
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.runId, runId),
          eq(transactions.stepKey, stepKey),
          eq(transactions.seq, seq),
          ne(transactions.state, "refused"),
          ne(transactions.state, "expired"),
        ),
      )
      .orderBy(asc(transactions.createdAt))
      .get();
    return row && fromRow(row);
  }

  /** A transaction and every replacement of it, oldest first. */
  family(originalId: string): TxRow[] {
    const all: TxRow[] = [];
    const queue = [this.require(originalId)];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      all.push(next);
      queue.push(
        ...this.db
          .select()
          .from(transactions)
          .where(eq(transactions.replaces, next.id))
          .all()
          .map(fromRow),
      );
    }
    return all.sort((a, b) => a.createdAt - b.createdAt);
  }

  /** The original a replacement belongs to. */
  originalOf(id: string): TxRow {
    let row = this.require(id);
    while (row.replaces !== null) {
      row = this.require(row.replaces);
    }
    return row;
  }

  /** The highest nonce Hilo has signed for a wallet on a chain. */
  highestNonce(from: Address, chainId: number): number | undefined {
    const row = this.db
      .select({ nonce: max(transactions.nonce) })
      .from(transactions)
      .where(
        and(
          eq(transactions.fromAddress, from),
          eq(transactions.chainId, chainId),
          ne(transactions.state, "refused"),
        ),
      )
      .get();
    return row?.nonce ?? undefined;
  }

  /** Transactions Hilo signed for a wallet at this nonce (any family), except refused ones. */
  atNonce(from: Address, chainId: number, nonce: number): EvmTxRow[] {
    return this.db
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.fromAddress, from),
          eq(transactions.chainId, chainId),
          eq(transactions.nonce, nonce),
          ne(transactions.state, "refused"),
        ),
      )
      .all()
      .map(fromRow)
      .map(evmTx);
  }

  /** Spent from a wallet in a token since `since`, by any transaction except `exceptTx`. */
  spentSince(
    walletAddress: string,
    network: LedgerNetwork,
    token: string,
    since: number,
    exceptTx?: string,
  ): bigint {
    return this.db
      .select()
      .from(spendLedger)
      .where(
        and(
          eq(spendLedger.walletAddress, ledgerText(network, walletAddress)),
          eq(spendLedger.network, networkId(network)),
          eq(spendLedger.token, ledgerText(network, token)),
          gt(spendLedger.at, since),
        ),
      )
      .all()
      .filter((entry) => entry.txId !== exceptTx)
      .reduce((sum, entry) => sum + BigInt(entry.amount), 0n);
  }

  /** What a transaction counted toward the limits. */
  spendsOf(txId: string): Spend[] {
    return this.db
      .select()
      .from(spendLedger)
      .where(eq(spendLedger.txId, txId))
      .all()
      .map((entry) => ({ token: entry.token, amount: BigInt(entry.amount) }));
  }

  /** Newest first, for the history. */
  list(options: { runId?: string; limit?: number } = {}): TxRow[] {
    const query = this.db.select().from(transactions);
    const rows =
      options.runId === undefined
        ? query
            .orderBy(desc(transactions.createdAt))
            .limit(options.limit ?? 100)
            .all()
        : query
            .where(eq(transactions.runId, options.runId))
            .orderBy(desc(transactions.createdAt))
            .all();
    return rows.map(fromRow);
  }

  /** Every transaction of a wallet, newest first: what it traded, for the removal check. */
  forWallet(walletId: string): TxRow[] {
    return this.db
      .select()
      .from(transactions)
      .where(eq(transactions.walletId, walletId))
      .orderBy(desc(transactions.createdAt))
      .all()
      .map(fromRow);
  }

  /** Transactions of a wallet not yet settled: removing it waits for them (ADR-0025). */
  unsettledOf(walletId: string): TxRow[] {
    return this.forWallet(walletId).filter(
      (tx) => tx.state === "signed" || tx.state === "broadcast" || tx.state === "stopping",
    );
  }

  /**
   * The creation that made an account, whatever became of it. Newest first, in case an address
   * ever repeats on a fork that was restarted.
   */
  creationOf(chainKey: string, account: string): SolanaTxRow | undefined {
    const row = this.db
      .select()
      .from(transactions)
      .where(
        and(
          eq(transactions.chainKey, chainKey),
          eq(transactions.purpose, "create-token"),
          sql`json_extract(${transactions.summary}, '$.meta.newAccount') = ${account}`,
        ),
      )
      .orderBy(desc(transactions.createdAt))
      .get();
    return row === undefined ? undefined : solanaTx(fromRow(row));
  }

  /** Transactions not yet settled: what the history must watch and a resume must finish. */
  unsettled(): TxRow[] {
    return this.list({ limit: 1000 }).filter(
      (tx) => tx.state === "signed" || tx.state === "broadcast" || tx.state === "stopping",
    );
  }
}
