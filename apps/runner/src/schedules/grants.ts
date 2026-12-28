import { randomUUID } from "node:crypto";
import { vaultOfChain, type SolanaAddress, type SolanaChainKey, type VaultKind } from "@hilo/graph";
import type { Address } from "viem";
import { eq } from "drizzle-orm";
import type { HiloDatabase } from "../db/database";
import { policies, policySpends } from "../db/schema";
import type { GrantWallet } from "../keystore/keystore";
import type { Vaults } from "../keystore/vaults";
import type { WriteIntent } from "../tx/pipeline";
import type { SolanaWriteIntent } from "../tx/solana-pipeline";
import type { Spend } from "../tx/tx-store";
import { evmTargetRefusal } from "./evm-grant-check";
import { solanaTargetRefusal } from "./solana-grant-check";

export const DEFAULT_GRANT_HOURS = 24;
export const MAX_GRANT_HOURS = 30 * 24;

export interface GrantBudget {
  /** `native`, or a token address or mint. */
  readonly token: string;
  readonly symbol: string;
  readonly decimals: number;
  readonly perTx: bigint;
  /** For the grant's whole lifetime. */
  readonly total: bigint;
}

interface CommonScope {
  readonly scriptId: string;
  readonly graphHash: string;
  readonly walletId: string;
  readonly walletIndex: number;
  readonly budgets: readonly GrantBudget[];
}

export interface EvmGrantScope extends CommonScope {
  readonly family: "evm";
  readonly address: Address;
  readonly chainKey: string;
  /** Who may receive transfers. */
  readonly recipients: readonly Address[];
  /** The router of the network's exchange, if the grant allows swaps (and exact approvals to it). */
  readonly router: Address | undefined;
}

export interface SolanaGrantScope extends CommonScope {
  readonly family: "solana";
  readonly address: SolanaAddress;
  readonly chainKey: SolanaChainKey;
  readonly recipients: readonly SolanaAddress[];
  /** Whether it may swap through Jupiter. */
  readonly swaps: boolean;
}

/** What a grant allows: one script (as it is now), one wallet, one network (ADR-0019). */
export type GrantScope = EvmGrantScope | SolanaGrantScope;

interface Lifetime {
  readonly id: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly state: "active" | "paused";
  /** Why it is paused. */
  readonly reason: string | undefined;
}

export type EvmGrant = EvmGrantScope & Lifetime;
export type SolanaGrant = SolanaGrantScope & Lifetime;
export type Grant = EvmGrant | SolanaGrant;

export interface GrantView extends Lifetime, Omit<CommonScope, "budgets"> {
  readonly family: Grant["family"];
  readonly address: string;
  readonly chainKey: string;
  readonly budgets: readonly (Omit<GrantBudget, "perTx" | "total"> & {
    readonly perTx: string;
    readonly total: string;
    readonly spent: string;
  })[];
}

/** A grant that cannot be created as asked; the message says what to change. */
export class GrantError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GrantError";
  }
}

/** A token as budgets are keyed: EVM addresses in lowercase; Solana's mints as they are. */
function tokenKey(grant: Grant, token: string): string {
  return grant.family === "evm" ? token.toLowerCase() : token;
}

/** Bigints as `{"$n": "123"}`, so a stored scope reads back as it was. */
function toJson(scope: GrantScope): string {
  return JSON.stringify(scope, (_key, value: unknown) =>
    typeof value === "bigint" ? { $n: value.toString() } : value,
  );
}

function fromJson(text: string): GrantScope {
  return JSON.parse(text, (_key, value: unknown) =>
    typeof value === "object" && value !== null && "$n" in value ? BigInt(String(value.$n)) : value,
  ) as GrantScope;
}

function walletOf(grant: Grant): GrantWallet {
  const { walletIndex: index } = grant;
  return grant.family === "evm"
    ? { family: "evm", index, address: grant.address }
    : { family: "solana", index, address: grant.address };
}

/** A grant that stopped signing. A paused one can go on with the password; an ended one is gone. */
export type GrantStop = (grant: Grant, reason: string, how: "paused" | "ended") => void;

/**
 * Schedule grants (ADR-0019, ADR-0028 §C4): created with the vault password and checked on every
 * transaction of a scheduled run. What a grant allows and what it spent are stored; its key is only
 * ever in the keystore's memory. So a restart, a lock by hand and the kill switch pause it, and
 * resuming it with the password keeps its expiry and what it spent.
 */
export class Grants {
  readonly #grants = new Map<string, Grant>();
  readonly #spent = new Map<string, Map<string, bigint>>();
  readonly #runs = new Map<string, string>();
  readonly #listeners = new Set<GrantStop>();
  #stopped = false;

  constructor(
    private readonly vaults: Vaults,
    private readonly db: HiloDatabase,
    private readonly now: () => number = () => Date.now(),
  ) {
    for (const row of db.select().from(policies).all()) {
      const { id, createdAt, expiresAt } = row;
      const restarted = row.state === "active";
      const grant: Grant = {
        ...fromJson(row.definition),
        id,
        createdAt,
        expiresAt,
        state: "paused",
        reason: restarted ? "The runner restarted." : (row.reason ?? undefined),
      };
      this.#grants.set(id, grant);
      this.#spent.set(id, new Map());
      if (restarted) {
        this.#store(grant);
      }
    }
    for (const { policyId, token, amount } of db.select().from(policySpends).all()) {
      const spent = this.#spent.get(policyId);
      spent?.set(token, (spent.get(token) ?? 0n) + BigInt(amount));
    }
  }

  /** For shutdown: from then on nothing is recorded, and the next start says it restarted. */
  stop(): void {
    this.#stopped = true;
  }

  /** Checks the password and holds the wallet's key. The hours are capped at 30 days. */
  async create(scope: GrantScope, hours: number, password: string): Promise<Grant> {
    if (!(hours > 0 && hours <= MAX_GRANT_HOURS)) {
      throw new GrantError(
        `A grant lasts between 1 hour and ${String(MAX_GRANT_HOURS / 24)} days.`,
      );
    }
    if (scope.budgets.length === 0) {
      throw new GrantError("Give the grant a budget for at least one token.");
    }
    for (const budget of scope.budgets) {
      if (budget.perTx <= 0n || budget.total < budget.perTx) {
        throw new GrantError(
          `The ${budget.symbol} budget needs an amount per transaction, and a total at least as large.`,
        );
      }
    }
    const createdAt = this.now();
    const grant: Grant = {
      ...scope,
      id: randomUUID(),
      createdAt,
      expiresAt: createdAt + hours * 3_600_000,
      state: "active",
      reason: undefined,
    };
    const { id, expiresAt } = grant;
    await this.vaults
      .forChain(scope.chainKey)
      .holdForGrants([{ id, wallets: [walletOf(grant)] }], password);
    this.#grants.set(id, grant);
    this.#spent.set(id, new Map());
    this.db
      .insert(policies)
      .values({
        id,
        vault: vaultOfChain(scope.chainKey) ?? "development",
        state: "active",
        definition: toJson(scope),
        createdAt,
        expiresAt,
      })
      .run();
    return grant;
  }

  /**
   * Lets paused grants of one vault sign again, all of them or none. They keep their expiry and
   * what they spent.
   */
  async resume(vault: VaultKind, ids: readonly string[], password: string): Promise<void> {
    const paused = (): Grant[] =>
      ids.map((id) => {
        const grant = this.peek(id);
        if (grant?.state !== "paused" || vaultOfChain(grant.chainKey) !== vault) {
          throw new GrantError("One of these is not paused any more. Look at the list again.");
        }
        return grant;
      });
    await this.vaults.of(vault).holdForGrants(
      paused().map((grant) => ({ id: grant.id, wallets: [walletOf(grant)] })),
      password,
    );
    // The password check is slow: one may have ended meanwhile, and its key goes again.
    let grants;
    try {
      grants = paused();
    } catch (error) {
      for (const id of ids) {
        this.vaults.of(vault).releaseGrant(id);
      }
      throw error;
    }
    for (const grant of grants) {
      this.#store({ ...grant, state: "active", reason: undefined });
    }
  }

  /** Called with each grant that stops signing, why, and whether it can be resumed. */
  onStop(listener: GrantStop): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** A live grant, or undefined. An expired one is ended here. */
  get(id: string): Grant | undefined {
    const grant = this.peek(id);
    return grant?.state === "active" ? grant : undefined;
  }

  /** The same, paused ones included. */
  peek(id: string): Grant | undefined {
    const grant = this.#grants.get(id);
    if (grant !== undefined && this.now() >= grant.expiresAt) {
      this.end(id, "The grant expired.");
      return undefined;
    }
    return grant;
  }

  /** Wipes its key. It keeps what it spent and its expiry, for `resume`. */
  pause(id: string, reason: string): void {
    const grant = this.#grants.get(id);
    if (grant === undefined) {
      return;
    }
    this.vaults.forChain(grant.chainKey).releaseGrant(id);
    if (grant.state === "active" && !this.#stopped) {
      this.#store({ ...grant, state: "paused", reason });
      this.#tell(grant, reason, "paused");
    }
  }

  /** Every active grant, or those of one vault. */
  pauseAll(reason: string, vault?: VaultKind): void {
    for (const { id, chainKey } of [...this.#grants.values()]) {
      if (vault === undefined || vaultOfChain(chainKey) === vault) {
        this.pause(id, reason);
      }
    }
  }

  /** Forgets the grant, with what it spent. */
  end(id: string, reason: string): void {
    const grant = this.#grants.get(id);
    if (grant === undefined) {
      return;
    }
    this.vaults.forChain(grant.chainKey).releaseGrant(id);
    if (this.#stopped) {
      return;
    }
    this.#grants.delete(id);
    this.#spent.delete(id);
    this.db.transaction((t) => {
      t.delete(policies).where(eq(policies.id, id)).run();
      t.delete(policySpends).where(eq(policySpends.policyId, id)).run();
    });
    this.#tell(grant, reason, "ended");
  }

  endAll(reason: string, vault?: VaultKind): void {
    for (const { id, chainKey } of [...this.#grants.values()]) {
      if (vault === undefined || vaultOfChain(chainKey) === vault) {
        this.end(id, reason);
      }
    }
  }

  #tell(grant: Grant, reason: string, how: "paused" | "ended"): void {
    for (const listener of [...this.#listeners]) {
      listener(grant, reason, how);
    }
  }

  #store(grant: Grant): void {
    this.#grants.set(grant.id, grant);
    this.db
      .update(policies)
      .set({ state: grant.state, reason: grant.reason ?? null })
      .where(eq(policies.id, grant.id))
      .run();
  }

  /** Paused ones included. */
  list(): GrantView[] {
    return [...this.#grants.keys()].flatMap((id) => {
      const grant = this.peek(id);
      return grant === undefined ? [] : [this.#view(grant)];
    });
  }

  #view(grant: Grant): GrantView {
    const spent = this.#spent.get(grant.id);
    return {
      ...grant,
      budgets: grant.budgets.map((budget) => ({
        ...budget,
        perTx: budget.perTx.toString(),
        total: budget.total.toString(),
        spent: (spent?.get(tokenKey(grant, budget.token)) ?? 0n).toString(),
      })),
    };
  }

  /** Ties a run to the grant it signs with. */
  bindRun(runId: string, grantId: string): void {
    this.#runs.set(runId, grantId);
  }

  unbindRun(runId: string): void {
    this.#runs.delete(runId);
  }

  /** The grant a run was started with, if any (whether it is still live or not). */
  grantIdOf(runId: string | undefined): string | undefined {
    return runId === undefined ? undefined : this.#runs.get(runId);
  }

  /**
   * Why the grant does not cover this transaction, or undefined if it does. `spends` is what the
   * transaction counts toward limits (see the pipeline's `counted`); `fee` is the most it can pay
   * for gas.
   */
  refusal(
    grantId: string,
    intent: WriteIntent,
    spends: readonly Spend[],
    fee = 0n,
  ): string | undefined {
    const grant = this.#covering(grantId, "evm", intent);
    if (typeof grant === "string") {
      return grant;
    }
    return (
      notAllowed(evmTargetRefusal(grant, intent, spends)) ??
      this.#budgetRefusal(grant, spends, fee, "network fees")
    );
  }

  /**
   * The same for Solana. `costs` is the network fee and the rent of the accounts it opens. Also
   * checks what the instructions do, which never changes afterwards: `useSolana` need not again.
   */
  async solanaRefusal(
    grantId: string,
    intent: SolanaWriteIntent,
    costs: bigint,
  ): Promise<string | undefined> {
    const grant = this.#covering(grantId, "solana", intent);
    if (typeof grant === "string") {
      return grant;
    }
    return (
      notAllowed(await solanaTargetRefusal(grant, intent)) ??
      this.#budgetRefusal(grant, summed(intent.spends), costs, "network fees and account rent")
    );
  }

  /** Records what a signed transaction used of the budget. Checks again first (under the lock). */
  use(grantId: string, intent: WriteIntent, spends: readonly Spend[], fee = 0n): void {
    const refusal = this.refusal(grantId, intent, spends, fee);
    if (refusal !== undefined) {
      throw new Error(refusal);
    }
    this.#record(grantId, spends, fee);
  }

  /**
   * The same for Solana, synchronously: nothing comes between the check and the record. One that
   * expires without landing stays counted, so a budget is never more than what was signed.
   */
  useSolana(grantId: string, intent: SolanaWriteIntent, costs: bigint): void {
    const grant = this.#covering(grantId, "solana", intent);
    const spends = summed(intent.spends);
    const refusal =
      typeof grant === "string"
        ? grant
        : this.#budgetRefusal(grant, spends, costs, "network fees and account rent");
    if (refusal !== undefined) {
      throw new Error(refusal);
    }
    this.#record(grantId, spends, costs);
  }

  /** The live grant, if it is for this wallet and network; otherwise why not. */
  #covering<F extends Grant["family"]>(
    grantId: string,
    family: F,
    intent: { readonly wallet: { readonly id: string }; readonly chainKey: string },
  ): Extract<Grant, { family: F }> | string {
    const grant = this.get(grantId);
    if (grant === undefined) {
      return "The schedule's grant has ended, so nothing was signed. Open Schedules to resume it.";
    }
    if (
      grant.family !== family ||
      intent.wallet.id !== grant.walletId ||
      intent.chainKey !== grant.chainKey
    ) {
      return `The grant covers ${grant.address} on ${grant.chainKey} only.`;
    }
    return grant as Extract<Grant, { family: F }>;
  }

  /**
   * `costs` (network fees; rent on Solana) count toward the native budget's total, not its
   * per-transaction amount, so runs that only pay fees still end when the budget does.
   */
  #budgetRefusal(
    grant: Grant,
    spends: readonly Spend[],
    costs: bigint,
    costsName: string,
  ): string | undefined {
    const spent = this.#spent.get(grant.id) ?? new Map<string, bigint>();
    if (costs > 0n) {
      const native = grant.budgets.find((candidate) => candidate.token === "native");
      if (native === undefined) {
        return "The grant has no budget for the native coin, which pays the network fee, so nothing was signed.";
      }
      const value = spends
        .filter((spend) => spend.token === "native")
        .reduce((sum, spend) => sum + spend.amount, 0n);
      if ((spent.get("native") ?? 0n) + value + costs > native.total) {
        return `The grant's ${native.symbol} budget (${costsName} included) is used up, so nothing was signed. Grant a new budget to continue.`;
      }
    }
    for (const spend of spends) {
      const key = tokenKey(grant, spend.token);
      const budget = grant.budgets.find((candidate) => tokenKey(grant, candidate.token) === key);
      if (budget === undefined) {
        return `The grant has no budget for ${spend.token === "native" ? "the native coin" : spend.token}, so nothing was signed.`;
      }
      if (spend.amount > budget.perTx) {
        return `This is more ${budget.symbol} than the grant allows per transaction, so nothing was signed.`;
      }
      if ((spent.get(key) ?? 0n) + spend.amount > budget.total) {
        return `The grant's ${budget.symbol} budget is used up, so nothing was signed. Grant a new budget to continue.`;
      }
    }
    return undefined;
  }

  #record(grantId: string, spends: readonly Spend[], costs: bigint): void {
    const grant = this.#grants.get(grantId);
    const spent = this.#spent.get(grantId);
    if (grant === undefined || spent === undefined) {
      return;
    }
    const at = this.now();
    this.db.transaction((t) => {
      for (const spend of [...spends, { token: "native", amount: costs }]) {
        if (spend.amount > 0n) {
          const token = tokenKey(grant, spend.token);
          const amount = spend.amount.toString();
          t.insert(policySpends).values({ policyId: grantId, token, amount, at }).run();
        }
      }
    });
    for (const spend of [...spends, { token: "native", amount: costs }]) {
      const key = tokenKey(grant, spend.token);
      spent.set(key, (spent.get(key) ?? 0n) + spend.amount);
    }
  }
}

function notAllowed(reason: string | undefined): string | undefined {
  return reason === undefined
    ? undefined
    : `${reason} The grant does not allow it, so nothing was signed.`;
}

/** One entry per token, so that two spends of one token are held to its budget together. */
function summed(spends: readonly Spend[]): Spend[] {
  const totals = new Map<string, bigint>();
  for (const { token, amount } of spends) {
    totals.set(token, (totals.get(token) ?? 0n) + amount);
  }
  return [...totals].map(([token, amount]) => ({ token, amount }));
}
