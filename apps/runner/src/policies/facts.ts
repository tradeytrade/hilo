import { findChain } from "@hilo/graph";
import { maxUint256, type Address } from "viem";
import type { DollarValue } from "../prices/dollars";
import { evmTargetRefusal } from "../schedules/evm-grant-check";
import { solanaTargetRefusal } from "../schedules/solana-grant-check";
import type { WriteIntent } from "../tx/pipeline";
import type { SolanaWriteIntent } from "../tx/solana-pipeline";
import type { Spend, TxPurpose } from "../tx/tx-store";
import type { RuleAction } from "./rule";

/** The script a transaction belongs to: its ID and `behaviorHash`. */
export interface ScriptFacts {
  readonly id: string;
  readonly hash: string;
}

/** What a transaction does, as far as Hilo can prove it from the bytes: what rules are matched to. */
export interface TxFacts {
  readonly chain: string;
  readonly walletId: string;
  readonly walletAddress: string;
  /** All of them must be allowed: a transfer inside a bundle needs both. */
  readonly actions: readonly RuleAction[];
  /** Hilo cannot tell what it does, or it does not do what it says. */
  readonly undecoded: string | undefined;
  /** Who receives a transfer or newly minted tokens, or may spend an approval (unless it is the exchange). */
  readonly recipient: string | undefined;
  /** What leaves the wallet, and what an approval lets someone take. One entry per token. */
  readonly spends: readonly Spend[];
  /** An exact approval for the swap that follows, which counts the amount itself. */
  readonly forSwap: Spend | undefined;
  /** What a swap brings into the wallet, written as in `spends`. A new token's first buy has none. */
  readonly buys: string | undefined;
  /** Network fees at their most, and account rent, in the native coin. */
  readonly costs: bigint;
  readonly script: ScriptFacts;
  /** What leaves the wallet in dollars, where a cap counts them. */
  readonly value?: DollarValue;
}

const ACTION: Partial<Record<TxPurpose, RuleAction>> = {
  transfer: "transfer",
  swap: "swap",
  approve: "approve",
  revoke: "approve",
  "create-token": "create-token",
  "create-config": "create-token",
  "mint-to": "create-token",
  "set-authority": "create-token",
  graduate: "create-token",
  "close-accounts": "close-accounts",
};

/** An approval from here on is unlimited in practice: always asked, whatever a rule says. */
export const UNLIMITED = maxUint256 / 2n;

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** One entry per token, tokens written as the ledger does. */
function summed(chain: string, spends: readonly Spend[]): Spend[] {
  const evm = findChain(chain)?.family === "evm";
  const totals = new Map<string, bigint>();
  for (const { token, amount } of spends) {
    const key = evm ? token.toLowerCase() : token;
    totals.set(key, (totals.get(key) ?? 0n) + amount);
  }
  return [...totals]
    .map(([token, amount]) => ({ token, amount }))
    .filter(({ amount }) => amount > 0n);
}

/** Undefined for what no rule may ever allow. `router`: the network's exchange, once checked. */
export function evmFacts(
  intent: WriteIntent,
  costs: bigint,
  router: Address | undefined,
  script: ScriptFacts,
): TxFacts | undefined {
  const { approval, chainKey: chain, wallet } = intent;
  const action = ACTION[intent.purpose];
  if (action === undefined || (approval?.amount ?? 0n) >= UNLIMITED) {
    return undefined;
  }
  let recipient: string | undefined;
  let buys: string | undefined = intent.approvalBuys;
  const undecoded = evmTargetRefusal(
    {
      address: wallet.address,
      chainKey: chain,
      router,
      allows: (to) => {
        recipient = to;
        return true;
      },
      approvalRefusal: (spender, _token, amount) => {
        recipient = router !== undefined && same(spender, router) ? undefined : spender;
        return amount === approval?.amount
          ? undefined
          : "The approval's encoded amount differs from what it declares.";
      },
      buys: (token) => {
        buys = token;
      },
    },
    // A revocation is an approval of nothing.
    intent.purpose === "revoke" ? { ...intent, purpose: "approve" } : intent,
    intent.spends,
  );
  const forSwap = approval !== undefined && intent.approvalSpentByNextTx === true;
  return {
    chain,
    walletId: wallet.id,
    walletAddress: wallet.address,
    // The approval a swap needs first belongs to that swap.
    actions: [forSwap && recipient === undefined ? "swap" : action],
    undecoded,
    recipient,
    spends: summed(chain, [
      ...intent.spends,
      ...(approval === undefined || forSwap ? [] : [approval]),
    ]),
    forSwap: forSwap ? summed(chain, [approval])[0] : undefined,
    buys: buys?.toLowerCase(),
    costs,
    script,
  };
}

/** `inside`: the batch or bundle it is part of, which a rule has to allow too. */
export async function solanaFacts(
  intent: SolanaWriteIntent,
  costs: bigint,
  script: ScriptFacts,
  inside?: "batch-sell" | "bundle",
): Promise<TxFacts | undefined> {
  const { purpose, chainKey: chain, wallet } = intent;
  const action = ACTION[purpose];
  if (action === undefined) {
    return undefined;
  }
  // Token launches and closing accounts are built by Hilo itself, and the pipeline holds each to the
  // balance changes it declared. Of those, only minting names someone who receives.
  let recipient: string | undefined = purpose === "mint-to" ? intent.to : undefined;
  const decoded = purpose === "transfer" || purpose === "swap";
  const undecoded = decoded
    ? await solanaTargetRefusal(
        {
          chainKey: chain,
          swaps: true,
          allows: (to) => {
            recipient = to;
            return true;
          },
        },
        intent,
      )
    : undefined;
  return {
    chain,
    walletId: wallet.id,
    walletAddress: wallet.address,
    actions: inside === "batch-sell" ? ["batch-sell"] : inside ? [inside, action] : [action],
    undecoded,
    recipient,
    spends: summed(chain, intent.spends),
    forSwap: undefined,
    // The pipeline refuses to sign unless this much of it arrives.
    buys: purpose === "swap" ? intent.receives?.token : undefined,
    costs,
    script,
  };
}
