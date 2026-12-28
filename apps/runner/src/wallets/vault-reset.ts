import { KNOWN_CHAINS, type ChainFamily } from "@hilo/graph";
import { and, count, eq, inArray, notInArray, sql, type SQL } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import type { HiloDatabase } from "../db/database";
import { runs, scripts, settings, spendLedger, steps, transactions, wallets } from "../db/schema";
import { BACKUP_KEYS } from "../db/settings";
import { RequestError } from "../http/errors";
import { KeystoreError, type Keystore } from "../keystore/keystore";
import type { WalletCheck, WalletChecker } from "./wallet-check";
import type { WalletService } from "./wallet-service";

/** What the person types to confirm. The editor shows the same words (`vault-reset-dialog.tsx`). */
export const RESET_PHRASE = "reset development vault";

/** Settings that belong to the vault, and go with it. Its schedules go with `removeAll`. */
const VAULT_SETTINGS = [BACKUP_KEYS.development];
/** Settings of one run: the key goes on with the run's ID. */
const RUN_SETTINGS = ["run-wallet:", "run-notified:"];
/** Settings of one network: the key goes on with the network's. */
const CHAIN_SETTING = "dbc-config:";

const MAINNET_KEYS = KNOWN_CHAINS.filter(({ network }) => network === "mainnet").map(
  ({ key }): string => key,
);

/**
 * What belongs to the development vault: everything not recorded for mainnet (ADR-0028). Written as
 * "not mainnet", so an old record without a network is still cleaned up; a mainnet one always names
 * its network, since it is written with the transaction.
 */
const MAINNET_RUN = sql`coalesce(json_extract(${runs.record}, '$.mode'), '') = 'mainnet'`;
const DEVELOPMENT = {
  runs: sql`not (${MAINNET_RUN})`,
  steps: sql`${steps.runId} not in (select ${runs.id} from ${runs} where ${MAINNET_RUN})`,
  transactions: notInArray(transactions.chainKey, MAINNET_KEYS),
  spends: sql`${spendLedger.txId} not in (select ${transactions.id} from ${transactions} where ${inArray(transactions.chainKey, MAINNET_KEYS)})`,
} as const satisfies Record<string, SQL>;

/** How many wallets are checked at once: each check reads every network of its family. */
const CHECKS_AT_ONCE = 4;

export interface ResetWallet {
  readonly id: string;
  readonly label: string;
  readonly family: ChainFamily;
  readonly address: string;
  readonly archived: boolean;
}

/** What a reset would remove, and what it keeps. Reads no network. */
export interface ResetPreview {
  /** Whether there is a vault to reset. */
  readonly vault: boolean;
  readonly wallets: readonly ResetWallet[];
  readonly schedules: number;
  readonly runs: number;
  readonly transactions: number;
  /** Entries of the 24-hour spending record. */
  readonly spends: number;
  /** Saved scripts: kept. */
  readonly scriptsKept: number;
  /** Why it cannot happen now, in words a person can act on. Empty when it can. */
  readonly blockers: readonly string[];
}

export interface ResetBalance {
  readonly walletId: string;
  readonly check: WalletCheck;
}

export interface VaultResetOptions {
  readonly db: HiloDatabase;
  readonly keystore: Keystore;
  readonly wallets: WalletService;
  readonly checker: Pick<WalletChecker, "check">;
  /** How many runs are running now. */
  readonly activeRuns: () => number;
  /** How many transactions are signed or sent and not settled yet. */
  readonly unsettled: () => number;
  readonly schedules: {
    count(): number;
    removeAll(reason: string): void;
  };
  /** Ends every grant (a schedule's or otherwise). */
  readonly endGrants: (reason: string) => void;
  /** Called after a reset, to forget cached checks and tell every editor. */
  readonly onReset: () => void;
}

/**
 * The development vault reset: removes the vault file, every wallet derived from it (removed ones
 * too), their schedules and grants, the spending record and the run history, so the next vault
 * starts from new words. Scripts, spending limits and other settings stay, and so does everything
 * of the mainnet vault: its file, wallets, runs, transactions and spending (ADR-0028 §B1).
 */
export class VaultReset {
  constructor(private readonly o: VaultResetOptions) {}

  preview(): ResetPreview {
    const total = (table: SQLiteTable, which?: SQL): number =>
      this.o.db.select({ n: count() }).from(table).where(which).get()?.n ?? 0;
    return {
      vault: this.o.keystore.status().state !== "none",
      wallets: this.#wallets(),
      schedules: this.o.schedules.count(),
      runs: total(runs, DEVELOPMENT.runs),
      transactions: total(transactions, DEVELOPMENT.transactions),
      spends: total(spendLedger, DEVELOPMENT.spends),
      scriptsKept: total(scripts),
      blockers: this.#blockers(),
    };
  }

  /** What every wallet holds on testnets, devnet and (read only) mainnets: test funds to see. */
  async balances(): Promise<ResetBalance[]> {
    const all = this.o.wallets.everyWallet("development");
    const results: ResetBalance[] = [];
    for (let i = 0; i < all.length; i += CHECKS_AT_ONCE) {
      const batch = all.slice(i, i + CHECKS_AT_ONCE);
      const checks = await Promise.all(batch.map((wallet) => this.o.checker.check(wallet)));
      checks.forEach((check, j) => {
        const wallet = batch[j];
        if (wallet !== undefined) {
          results.push({ walletId: wallet.id, check });
        }
      });
    }
    return results;
  }

  /**
   * Resets, if the phrase was typed exactly and the password is the vault's. Refused while a run
   * runs or a transaction is not settled: its journal would be lost.
   */
  async reset(password: string, typed: string): Promise<void> {
    if (this.o.keystore.status().state === "none") {
      throw new KeystoreError("missing", "There is no development vault to reset.");
    }
    if (typed.trim().toLowerCase() !== RESET_PHRASE) {
      throw new RequestError(400, `Type "${RESET_PHRASE}" to confirm.`);
    }
    this.#refuseIfBlocked();
    await this.o.keystore.verifyPassword(password);
    // Checked again: a run may have started while the password was checked.
    this.#refuseIfBlocked();
    const reason = "The development vault was reset.";
    this.o.schedules.removeAll(reason);
    this.o.endGrants(reason);
    this.#wipeRecords();
    this.o.keystore.erase();
    this.o.onReset();
  }

  #refuseIfBlocked(): void {
    const [blocker] = this.#blockers();
    if (blocker !== undefined) {
      throw new RequestError(409, blocker);
    }
  }

  #blockers(): string[] {
    const blockers: string[] = [];
    const running = this.o.activeRuns();
    if (running > 0) {
      blockers.push(
        `${plural(running, "run is", "runs are")} running. Stop ${running === 1 ? "it" : "them"} first.`,
      );
    }
    const unsettled = this.o.unsettled();
    if (unsettled > 0) {
      blockers.push(
        `${plural(unsettled, "transaction is", "transactions are")} not settled yet. Wait until ${unsettled === 1 ? "it is" : "they are"}, or speed up or cancel ${unsettled === 1 ? "it" : "them"} in Run History.`,
      );
    }
    return blockers;
  }

  #wallets(): ResetWallet[] {
    const archived = new Set(this.o.wallets.archived().map(({ id }) => id));
    return this.o.wallets.everyWallet("development").map(({ id, label, family, address }) => ({
      id,
      label,
      family,
      address,
      archived: archived.has(id),
    }));
  }

  /** One database transaction: either every development record goes, or none does. */
  #wipeRecords(): void {
    this.o.db.transaction((t) => {
      // Before the runs, which say what mode a step or a setting belongs to.
      t.delete(steps).where(DEVELOPMENT.steps).run();
      for (const prefix of RUN_SETTINGS) {
        const ofRun = sql`${prefix} || ${runs.id} || ':'`;
        const ofMainnet = sql`exists (select 1 from ${runs} where ${MAINNET_RUN} and substr(${settings.key}, 1, length(${ofRun})) = ${ofRun})`;
        t.delete(settings)
          .where(and(startsWith(prefix), sql`not ${ofMainnet}`))
          .run();
      }
      t.delete(runs).where(DEVELOPMENT.runs).run();
      // Before the transactions, which say what network a spend was on.
      t.delete(spendLedger).where(DEVELOPMENT.spends).run();
      t.delete(transactions).where(DEVELOPMENT.transactions).run();
      t.delete(wallets).where(eq(wallets.vault, "development")).run();
      t.delete(settings).where(inArray(settings.key, VAULT_SETTINGS)).run();
      t.delete(settings)
        .where(
          and(
            startsWith(CHAIN_SETTING),
            ...MAINNET_KEYS.map((key) => sql`not ${startsWith(`${CHAIN_SETTING}${key}:`)}`),
          ),
        )
        .run();
    });
  }
}

/** Exact text, unlike LIKE, where "_" in an ID would match any character. */
function startsWith(prefix: string): SQL {
  return sql`substr(${settings.key}, 1, ${prefix.length}) = ${prefix}`;
}

function plural(n: number, one: string, many: string): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}
