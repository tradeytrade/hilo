import { vaultOfChain, type VaultKind } from "@hilo/graph";
import type { TxFacts } from "./facts";
import { leaving, mismatch, type RuleLedger } from "./match";
import type { Policies, Policy } from "./policies";
import { breadth } from "./rule";

/** The preset's IDs are fixed, so what it signed in 24 hours counts whenever it was turned on. */
export const EVERYTHING: Readonly<Record<VaultKind, string>> = {
  development: "everything-development",
  mainnet: "everything-mainnet",
};

export type RulePolicy = Extract<Policy, { kind: "rule" }>;

export interface AskedOf {
  readonly transactions: readonly TxFacts[];
  /** Above a spending limit: only a rule that overrides them may sign it. */
  readonly aboveLimits: boolean;
}

/** A rule that covers the transactions, already charged for them. */
export interface Permit {
  readonly id: string;
  readonly name: string;
  readonly overridesLimits: boolean;
  /**
   * Whether the rule may still sign, on the terms this was charged under: it was not paused, deleted,
   * changed or expired since. Resuming or renewing it changes no terms.
   */
  readonly stands: () => boolean;
  /** Nothing was signed after all: takes the charge back. Harmless twice. */
  readonly release: () => void;
  /** The same for each transaction, in the order asked: one of a batch may fail on its own. */
  readonly releases: readonly (() => void)[];
}

export type RuleAnswer =
  | { readonly permit: Permit }
  /** `note`: a rule covers it but for an amount, which the dialog mentions. */
  | { readonly permit: undefined; readonly note: string | undefined };

/** The owner's rules (ADR-0028 §C1): which one, if any, lets a transaction be signed unasked. */
export class Rules {
  constructor(
    private readonly policies: Policies,
    /** The addresses of a vault's wallets. */
    private readonly own: (vault: VaultKind) => ReadonlySet<string>,
    private readonly now: () => number = () => Date.now(),
  ) {}

  list(): RulePolicy[] {
    return this.policies.list().filter((policy) => policy.kind === "rule");
  }

  /**
   * Whether what is signed on this network has to be valued in dollars: also while the preset has no
   * cap, so that one added later counts the last 24 hours.
   */
  countsDollars(chain: string): boolean {
    const id = EVERYTHING.mainnet;
    return vaultOfChain(chain) === "mainnet" && this.policies.get(id) !== undefined;
  }

  /**
   * The narrowest active rule that covers all of these, charged for them in the same step: nothing
   * runs between the check and the charge, so two sends cannot both use what is left.
   */
  permit({ transactions, aboveLimits }: AskedOf): RuleAnswer {
    let note: string | undefined;
    const candidates = this.list()
      .filter(({ state }) => state === "active")
      .sort((a, b) => breadth(a.definition) - breadth(b.definition));
    for (const policy of candidates) {
      const held = transactions.every((tx) => this.policies.holds(policy, tx.walletAddress));
      if (
        transactions.length === 0 ||
        !held ||
        (aboveLimits && !policy.definition.overrideLimits)
      ) {
        continue;
      }
      const found = this.#charge(policy, transactions);
      if (Array.isArray(found)) {
        const { id, definition } = policy;
        return {
          permit: {
            id,
            name: definition.name,
            overridesLimits: definition.overrideLimits,
            stands: () => this.policies.get(id)?.definition === definition,
            release: () => {
              takeBack(found);
            },
            releases: found,
          },
        };
      }
      note ??= found;
    }
    return { permit: undefined, note };
  }

  /** Charges them one by one, so each counts for the next. All of them, or none. */
  #charge(
    policy: RulePolicy,
    transactions: readonly TxFacts[],
  ): (() => void)[] | string | undefined {
    const undo: (() => void)[] = [];
    for (const tx of transactions) {
      const problem = mismatch(policy.definition, tx, this.#ledger(policy));
      if (problem !== undefined) {
        takeBack(undo);
        return problem.cap
          ? `"${policy.definition.name}" does not allow ${problem.reason}`
          : undefined;
      }
      undo.push(
        this.policies.charge(
          policy.id,
          [...leaving(tx)].map(([token, amount]) => ({
            chain: tx.chain,
            token,
            amount,
            // Once per transaction: each has a native charge, for its fee.
            ...(token === "native" && typeof tx.value === "bigint" ? { microUsd: tx.value } : {}),
          })),
        ),
      );
    }
    return undo;
  }

  #ledger({ id, startedAt, vault }: RulePolicy): RuleLedger {
    const own = this.own(vault);
    return {
      spent: (chain, token, since) => this.policies.spent(id, chain, token, since),
      spentUsd: (since) => this.policies.spentUsd(id, since),
      startedAt,
      now: this.now(),
      isOwn: (address) => own.has(address) || own.has(address.toLowerCase()),
    };
  }
}

function takeBack(charges: readonly (() => void)[]): void {
  for (const release of charges) {
    release();
  }
}
