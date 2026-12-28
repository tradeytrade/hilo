import { findChain, nativeToken, vaultOfChain } from "@hilo/graph";
import { formatUnits } from "viem";
import type { TxFacts } from "./facts";
import type { Rule, TokenCap } from "./rule";

const DAY_MS = 24 * 3_600_000;

/** What a rule already used, and when it is now. */
export interface RuleLedger {
  /** Base units of a token that left under this rule since a moment. */
  readonly spent: (chain: string, token: string, since: number) => bigint;
  /** Millionths of a dollar that left under this rule since a moment, on every network. */
  readonly spentUsd: (since: number) => bigint;
  readonly startedAt: number;
  readonly now: number;
  /** Whether an address is one of the wallets of the rule's vault. */
  readonly isOwn: (address: string) => boolean;
}

export interface Mismatch {
  readonly reason: string;
  /** Everything matches but an amount: worth saying in the dialog that asks instead. */
  readonly cap: boolean;
}

const other = (reason: string): Mismatch => ({ reason, cap: false });
const capped = (reason: string): Mismatch => ({ reason, cap: true });

function sameAddress(chain: string, a: string, b: string): boolean {
  return findChain(chain)?.family === "evm" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function capOf(rule: Rule, chain: string, token: string): TokenCap | undefined {
  return rule.caps.find((cap) => cap.chain === chain && sameAddress(chain, cap.token, token));
}

/**
 * Why a rule does not cover a transaction, or undefined if it does (ADR-0028 §C1). Pure: it reads
 * nothing but what it is given, and anything it does not recognize is a mismatch.
 */
export function mismatch(rule: Rule, tx: TxFacts, ledger: RuleLedger): Mismatch | undefined {
  const { chain, script, recipient } = tx;
  if (vaultOfChain(chain) !== rule.vault) {
    return other("It is for the networks of another vault.");
  }
  if (rule.networks !== "all" && !rule.networks.includes(chain)) {
    return other("It is not for this network.");
  }
  if (rule.wallets !== "any" && !rule.wallets.includes(tx.walletId)) {
    return other("It is not for this wallet.");
  }
  if (tx.actions.length === 0) {
    return other("Hilo cannot tell what this does.");
  }
  if (rule.actions !== "any" && !tx.actions.every((action) => rule.actions.includes(action))) {
    return other("It does not allow this action.");
  }
  if (tx.undecoded !== undefined) {
    return other(tx.undecoded);
  }
  if (
    rule.scripts !== "any" &&
    !rule.scripts.some(
      ({ id, hash }) => id === script.id && (hash === undefined || hash === script.hash),
    )
  ) {
    return other("It is not for this script, or not for this version of it.");
  }
  if (
    recipient !== undefined &&
    !rule.recipients.any &&
    !(rule.recipients.ownWallets && ledger.isOwn(recipient)) &&
    !rule.recipients.addresses.some((allowed) => sameAddress(chain, allowed, recipient))
  ) {
    return other(`${recipient} is not an allowed recipient.`);
  }
  const amounts = [...tx.spends, ...(tx.forSwap === undefined ? [] : [tx.forSwap])];
  for (const { token } of amounts) {
    const cap = capOf(rule, chain, token);
    if (cap === undefined ? !rule.anyToken : cap.buyOnly === true) {
      return other("It does not allow this token.");
    }
  }
  if (tx.buys !== undefined && !rule.anyToken && capOf(rule, chain, tx.buys) === undefined) {
    return other("It does not allow buying this token.");
  }
  if (!rule.anyToken && capOf(rule, chain, "native") === undefined) {
    return other(`It does not include ${nativeToken(chain).symbol}, which pays the network fee.`);
  }
  for (const { token, amount } of amounts) {
    const cap = capOf(rule, chain, token);
    if (cap?.perTx !== undefined && amount > cap.perTx) {
      return capped(`more than ${text(cap, cap.perTx)} per transaction`);
    }
  }
  return overUsed(rule, tx, ledger);
}

/** What a transaction takes from the wallet at most, per token, fees and rent included. */
export function leaving({ spends, costs }: TxFacts): Map<string, bigint> {
  const all = new Map(spends.map(({ token, amount }) => [token, amount]));
  return all.set("native", (all.get("native") ?? 0n) + costs);
}

/** The caps over time. Fees and rent count toward them, not toward the amount per transaction. */
function overUsed(rule: Rule, tx: TxFacts, ledger: RuleLedger): Mismatch | undefined {
  for (const [token, amount] of leaving(tx)) {
    const cap = capOf(rule, tx.chain, token);
    if (cap === undefined) {
      continue;
    }
    const after = (since: number): bigint => ledger.spent(tx.chain, token, since) + amount;
    if (cap.perDay !== undefined && after(ledger.now - DAY_MS) > cap.perDay) {
      return capped(`more than ${text(cap, cap.perDay)} in 24 hours`);
    }
    if (cap.total !== undefined && after(ledger.startedAt) > cap.total) {
      return capped(`more than ${text(cap, cap.total)} in total`);
    }
  }
  return overDollars(rule, tx, ledger);
}

/** The preset's cap in dollars. Without a value it cannot be counted, so it is asked (§C2). */
function overDollars(
  { capMicroUsd: cap }: Rule,
  { value }: TxFacts,
  ledger: RuleLedger,
): Mismatch | undefined {
  if (cap === undefined) {
    return undefined;
  }
  if (typeof value !== "bigint") {
    return capped(`what has no dollar price now (${value?.missing ?? "unknown"})`);
  }
  return ledger.spentUsd(ledger.now - DAY_MS) + value > cap
    ? capped(`more than $${formatUnits(cap, 6)} in 24 hours`)
    : undefined;
}

function text({ symbol, decimals }: TokenCap, amount: bigint): string {
  return `${formatUnits(amount, decimals)} ${symbol}`;
}
