import { findChain, walletUses, type Graph } from "@hilo/graph";
import type { TxRow } from "../tx/tx-store";
import type { WalletCheck, WalletChecker } from "./wallet-check";
import type { WalletRow, WalletService } from "./wallet-service";

/** How long a check stands before the panel needs a new one. Removing always checks again. */
export const CHECK_TTL_MS = 60_000;

/** Something other than a balance that keeps a wallet in Hilo (ADR-0025 §4). */
export interface Blocker {
  readonly kind: "pending" | "schedule" | "last";
  /** What it is and what to do about it, to show as it is. */
  readonly message: string;
}

/** A schedule, as far as removing a wallet cares. */
export interface ScheduleUse {
  readonly scriptName: string;
  readonly walletId: string;
  readonly graph: Graph | undefined;
}

/** Whether a wallet can be removed, and why not. */
export interface RemovalReview {
  readonly walletId: string;
  readonly blockers: readonly Blocker[];
  /** Absent until the networks were read. */
  readonly check: WalletCheck | undefined;
  /** No blocker, and every network answered empty. */
  readonly removable: boolean;
}

export interface WalletRemovalsOptions {
  readonly wallets: WalletService;
  readonly checker: WalletChecker;
  readonly unsettled: (walletId: string) => readonly TxRow[];
  readonly schedules: () => readonly ScheduleUse[];
  /** It left Hilo: no rule needs its key any more. */
  readonly onRemoved?: (wallet: WalletRow) => void;
  readonly now?: () => number;
}

const FAMILY_NAMES = { evm: "EVM", solana: "Solana" } as const;

/**
 * The removal rules (ADR-0025): a wallet leaves Hilo only when it holds nothing on any network and
 * nothing else needs it. Each rule says what blocks it in words a person can act on.
 */
export class WalletRemovals {
  readonly #checks = new Map<string, WalletCheck>();
  /** One check per wallet at a time: a second request waits for the first. */
  readonly #running = new Map<string, Promise<WalletCheck>>();
  readonly #now: () => number;

  constructor(private readonly o: WalletRemovalsOptions) {
    this.#now = o.now ?? Date.now;
  }

  /** What blocks a wallet without reading any network. */
  blockers(wallet: WalletRow): Blocker[] {
    const blockers: Blocker[] = [];
    for (const tx of this.o.unsettled(wallet.id)) {
      const network = findChain(tx.chainKey)?.name ?? tx.chainKey;
      blockers.push({
        kind: "pending",
        message: `"${tx.summary.title}" on ${network} is not settled yet. Wait until it is, or speed it up or cancel it in Run History.`,
      });
    }
    for (const schedule of this.o.schedules()) {
      const uses =
        schedule.walletId === wallet.id ||
        (schedule.graph !== undefined &&
          walletUses(schedule.graph).some(({ walletId }) => walletId === wallet.id));
      if (uses) {
        blockers.push({
          kind: "schedule",
          message: `The schedule of "${schedule.scriptName}" uses ${wallet.label}. Delete that schedule first, in the Schedules tab.`,
        });
      }
    }
    const alike = this.o.wallets
      .inVault(wallet.vault)
      .filter(({ family }) => family === wallet.family);
    if (alike.length <= 1) {
      blockers.push({
        kind: "last",
        message: `${wallet.label} is your only ${wallet.vault === "mainnet" ? "mainnet " : ""}${FAMILY_NAMES[wallet.family]} wallet. Create another one before removing it.`,
      });
    }
    return blockers;
  }

  /** The rules for a wallet, reading the networks unless a recent check stands (or `fresh`). */
  async review(id: string, options: { readonly fresh?: boolean } = {}): Promise<RemovalReview> {
    const wallet = this.o.wallets.get(id);
    const known = this.#checks.get(id);
    const check =
      !options.fresh && known !== undefined && this.#now() - known.checkedAt < CHECK_TTL_MS
        ? known
        : await this.#check(wallet);
    return this.#review(wallet, check);
  }

  /** What is known without reading networks: the blockers, and a check that still stands. */
  cached(id: string): RemovalReview {
    const wallet = this.o.wallets.get(id);
    const known = this.#checks.get(id);
    const fresh = known !== undefined && this.#now() - known.checkedAt < CHECK_TTL_MS;
    return this.#review(wallet, fresh ? known : undefined);
  }

  /**
   * Removes a wallet when every rule passes, with networks read again now: what the editor showed
   * may be a minute old. Returns the review either way.
   */
  async remove(id: string): Promise<RemovalReview & { readonly removed: boolean }> {
    const wallet = this.o.wallets.get(id);
    const quick = this.blockers(wallet);
    if (quick.length > 0) {
      return { ...this.#review(wallet, this.#checks.get(id)), removed: false };
    }
    const review = this.#review(wallet, await this.#check(wallet));
    if (!review.removable) {
      return { ...review, removed: false };
    }
    this.o.wallets.archive(id);
    this.o.onRemoved?.(wallet);
    this.#checks.delete(id);
    return { ...review, removed: true };
  }

  /** Forgets every check: after the vault reset, none of these wallets exist. */
  forgetAll(): void {
    this.#checks.clear();
  }

  /** Forgets a wallet's check, for example after its token accounts were closed. */
  forget(id: string): void {
    this.#checks.delete(id);
  }

  #review(wallet: WalletRow, check: WalletCheck | undefined): RemovalReview {
    const blockers = this.blockers(wallet);
    return {
      walletId: wallet.id,
      blockers,
      check,
      removable: blockers.length === 0 && check?.empty === true,
    };
  }

  #check(wallet: WalletRow): Promise<WalletCheck> {
    let running = this.#running.get(wallet.id);
    if (running === undefined) {
      running = this.o.checker
        .check(wallet)
        .then((check) => {
          this.#checks.set(wallet.id, check);
          return check;
        })
        .finally(() => this.#running.delete(wallet.id));
      this.#running.set(wallet.id, running);
    }
    return running;
  }
}

/** Why a wallet stays, in one sentence: for Remove Wallet's Reason and the button's tooltip. */
export function reasonOf(wallet: WalletRow, review: RemovalReview): string {
  const [blocker] = review.blockers;
  if (blocker !== undefined) {
    return blocker.message;
  }
  const check = review.check;
  if (check === undefined) {
    return `${wallet.label} has not been checked yet.`;
  }
  const holding = check.networks.filter(({ state }) => state === "holds");
  if (holding.length > 0) {
    const where = holding
      .map(({ name, holdings, emptyAccounts }) => {
        const what = [
          ...holdings,
          ...(emptyAccounts === undefined
            ? []
            : [
                `${String(emptyAccounts.count)} empty token account${emptyAccounts.count === 1 ? "" : "s"} (${emptyAccounts.rent} of rent)`,
              ]),
        ];
        return `${what.join(", ")} on ${name}`;
      })
      .join("; ");
    return `${wallet.label} still holds ${where}. Move it out first.`;
  }
  const unchecked = check.networks.filter(({ state }) => state === "unchecked");
  if (unchecked.length > 0) {
    return `${unchecked.map(({ name }) => name).join(", ")} could not be checked, so ${wallet.label} stays. Try again in a minute.`;
  }
  return `${wallet.label} holds nothing on any network Hilo checked.`;
}
