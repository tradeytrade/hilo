import type { Address } from "viem";
import type { WriteIntent } from "../tx/pipeline";
import type { SolanaWriteIntent } from "../tx/solana-pipeline";
import { evmFacts, solanaFacts, type ScriptFacts, type TxFacts } from "./facts";
import type { RuleAnswer, Rules } from "./rules";

const NONE: RuleAnswer = { permit: undefined, note: undefined };

/** A Solana write and the fees and rent it can cost. */
export interface SolanaAsk {
  readonly intent: SolanaWriteIntent;
  readonly costs: bigint;
}

/**
 * What the pipelines ask before they show a dialog: does a rule cover this? Only runs are ever
 * covered: what a person clicks in Hilo (Revoke, Speed up, removing a wallet) is always asked.
 */
export class RuleGate {
  constructor(
    private readonly rules: Rules,
    private readonly o: {
      /** The script of a run that is going. */
      readonly scriptOf: (runId: string) => ScriptFacts | undefined;
      /** The network's exchange, once its contracts were checked. */
      readonly routerOf: (chainKey: string) => Promise<Address | undefined>;
    },
  ) {}

  isActive(ruleId: string): boolean {
    return this.rules.isActive(ruleId);
  }

  async evm(
    runId: string | undefined,
    intent: WriteIntent,
    costs: bigint,
    aboveLimits: boolean,
  ): Promise<RuleAnswer> {
    const script = this.#script(runId);
    if (script === undefined) {
      return NONE;
    }
    const router = await this.o.routerOf(intent.chainKey);
    return this.#ask([evmFacts(intent, costs, router, script)], aboveLimits);
  }

  /** Several at once are covered by one rule, all of them, or by none. */
  async solana(
    runId: string | undefined,
    asks: readonly SolanaAsk[],
    aboveLimits: boolean,
    inside?: "batch-sell" | "bundle",
  ): Promise<RuleAnswer> {
    const script = this.#script(runId);
    if (script === undefined) {
      return NONE;
    }
    const facts = await Promise.all(
      asks.map(({ intent, costs }) => solanaFacts(intent, costs, script, inside)),
    );
    return this.#ask(facts, aboveLimits);
  }

  #script(runId: string | undefined): ScriptFacts | undefined {
    const active = this.rules.list().some(({ state }) => state === "active");
    return runId === undefined || !active ? undefined : this.o.scriptOf(runId);
  }

  #ask(facts: readonly (TxFacts | undefined)[], aboveLimits: boolean): RuleAnswer {
    const transactions = facts.filter((each) => each !== undefined);
    return transactions.length === facts.length
      ? this.rules.permit({ transactions, aboveLimits })
      : NONE;
  }
}
