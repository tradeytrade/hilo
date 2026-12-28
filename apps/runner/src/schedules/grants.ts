import { randomUUID } from "node:crypto";
import { exchangeOn, type SolanaAddress, type SolanaChainKey, type VaultKind } from "@hilo/graph";
import type { Address } from "viem";
import { policyVault, type Policies, type Policy } from "../policies/policies";
import type { WriteIntent } from "../tx/pipeline";
import type { SolanaWriteIntent } from "../tx/solana-pipeline";
import type { Spend } from "../tx/tx-store";
import { evmTargetRefusal, type EvmScope } from "./evm-grant-check";
import { solanaTargetRefusal, type SolanaScope } from "./solana-grant-check";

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

/** A grant that stopped signing. A paused one can go on with the password; an ended one is gone. */
export type GrantStop = (grant: Grant, reason: string, how: "paused" | "ended") => void;

function grantOf(policy: Policy | undefined): Grant | undefined {
  if (policy?.kind !== "schedule" || policy.state === "expired") {
    return undefined;
  }
  const { id, startedAt: createdAt, expiresAt, state, reason } = policy;
  return { ...policy.definition, id, createdAt, expiresAt, state, reason };
}

/**
 * Schedule grants (ADR-0019, ADR-0028 §C5): created with the vault password and checked on every
 * transaction of a scheduled run. `Policies` keeps them, holds their keys, and pauses them.
 */
export class Grants {
  readonly #runs = new Map<string, string>();

  constructor(
    private readonly policies: Policies,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** See `Policies.watch`: a schedule stopped by its own ID while its grant is being made. */
  watch(vault: VaultKind, scheduleId: string): () => boolean {
    return this.policies.watch(vault, scheduleId);
  }

  interrupt(scheduleId: string): void {
    this.policies.interrupt(scheduleId);
  }

  /** Checks the password and holds the wallet's key. The hours are capped at 30 days. */
  async create(
    scope: GrantScope,
    hours: number,
    password: string,
    interrupted?: () => boolean,
  ): Promise<Grant> {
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
    const startedAt = this.now();
    const grant = grantOf(
      await this.policies.activate(
        {
          id: randomUUID(),
          kind: "schedule",
          vault: policyVault(scope.chainKey),
          definition: scope,
          startedAt,
          expiresAt: startedAt + hours * 3_600_000,
        },
        password,
        interrupted,
      ),
    );
    if (grant === undefined) {
      throw new Error("The grant was not made.");
    }
    return grant;
  }

  /** Called with each grant that stops signing, why, and whether it can be resumed. */
  onStop(listener: GrantStop): () => void {
    return this.policies.onStop((policy, reason, how) => {
      const grant = grantOf(policy);
      if (grant !== undefined) {
        listener(grant, reason, how);
      }
    });
  }

  /** A live grant, or undefined. */
  get(id: string): Grant | undefined {
    return grantOf(this.policies.get(id));
  }

  resume(vault: VaultKind, ids: readonly string[], password: string): Promise<void> {
    return this.policies.resume(vault, ids, password);
  }

  pause(id: string, reason: string): void {
    this.policies.pause(id, reason);
  }

  end(id: string, reason: string): void {
    this.policies.end(id, reason);
  }

  /** Paused ones included. */
  list(): GrantView[] {
    return this.policies.list().flatMap((policy) => {
      const grant = grantOf(policy);
      return grant === undefined ? [] : [this.#view(grant)];
    });
  }

  #spent(grant: Grant, token: string): bigint {
    return this.policies.spent(grant.id, grant.chainKey, tokenKey(grant, token), grant.createdAt);
  }

  #view(grant: Grant): GrantView {
    return {
      ...grant,
      budgets: grant.budgets.map((budget) => ({
        ...budget,
        perTx: budget.perTx.toString(),
        total: budget.total.toString(),
        spent: this.#spent(grant, budget.token).toString(),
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
      notAllowed(evmTargetRefusal(evmScope(grant), intent, spends)) ??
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
      notAllowed(await solanaTargetRefusal(solanaScope(grant), intent)) ??
      this.#budgetRefusal(grant, summed(intent.spends), costs, "network fees and account rent")
    );
  }

  /** Records what a signed transaction used of the budget. Checks again first (under the lock). */
  use(grantId: string, intent: WriteIntent, spends: readonly Spend[], fee = 0n): void {
    const refusal = this.refusal(grantId, intent, spends, fee);
    const grant = this.get(grantId);
    if (refusal !== undefined || grant === undefined) {
      throw new Error(refusal ?? "The schedule's grant has ended, so nothing was signed.");
    }
    this.#record(grant, spends, fee);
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
    if (refusal !== undefined || typeof grant === "string") {
      throw new Error(refusal);
    }
    this.#record(grant, spends, costs);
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
    if (costs > 0n) {
      const native = grant.budgets.find((candidate) => candidate.token === "native");
      if (native === undefined) {
        return "The grant has no budget for the native coin, which pays the network fee, so nothing was signed.";
      }
      const value = spends
        .filter((spend) => spend.token === "native")
        .reduce((sum, spend) => sum + spend.amount, 0n);
      if (this.#spent(grant, "native") + value + costs > native.total) {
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
      if (this.#spent(grant, spend.token) + spend.amount > budget.total) {
        return `The grant's ${budget.symbol} budget is used up, so nothing was signed. Grant a new budget to continue.`;
      }
    }
    return undefined;
  }

  #record(grant: Grant, spends: readonly Spend[], costs: bigint): void {
    this.policies.charge(
      grant.id,
      [...spends, { token: "native", amount: costs }].map(({ token, amount }) => ({
        chain: grant.chainKey,
        token: tokenKey(grant, token),
        amount,
      })),
    );
  }
}

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

function evmScope({ address, chainKey, router, recipients, budgets }: EvmGrant): EvmScope {
  return {
    address,
    chainKey,
    router,
    allows: (to) => recipients.some((recipient) => same(recipient, to)),
    approvalRefusal: (spender, token, amount) => {
      if (router === undefined || !same(spender, router)) {
        return `Approvals are allowed only to the ${exchangeOn(chainKey) ?? "exchange"} router, for swaps.`;
      }
      const budget = budgets.find((candidate) => same(candidate.token, token));
      return budget === undefined || amount > budget.perTx
        ? "The approval is larger than the grant allows per transaction."
        : undefined;
    },
  };
}

function solanaScope({ chainKey, swaps, recipients }: SolanaGrant): SolanaScope {
  return { chainKey, swaps, allows: (to) => recipients.some((recipient) => recipient === to) };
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
