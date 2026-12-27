import { HiloError, defineDynamicNode, type Sale } from "@hilo/engine";
import {
  amountOf,
  formatAmount,
  nativeToken,
  pin,
  tokenKey,
  type Amount,
  type ChainRef,
  type TokenRef,
  type WalletRef,
} from "@hilo/graph";
import { z } from "zod";
import { hint } from "../shared/hints";
import {
  ONCHAIN_TIMEOUT_MS,
  chainOrDefault,
  confirmationsField,
  deadlineField,
  slippageField,
} from "../shared/values";

const MAX_SALES = 100;
/** Sales go one after another, each waiting to land. */
const TIMEOUT_MS = 6 * ONCHAIN_TIMEOUT_MS;

export const sellBatchNode = defineDynamicNode({
  type: "action.sellBatch",
  title: "Sell Batch",
  category: "actions",
  description:
    "Sells several tokens, each in its own transaction, so one failure does not undo the rest. On Solana a single confirmation lists every sale. Without Receive it sells for the native coin.",
  example: "Sell half of every token a wallet holds.",
  config: z.object({
    sell: z
      .enum(["percent", "amounts"])
      .default("percent")
      .meta(hint({ labels: { percent: "A percentage of each token", amounts: "Exact amounts" } })),
    percent: z
      .number()
      .min(0.01, "Sell at least 0.01 %.")
      .max(100, "At most 100 % of a token can be sold.")
      .default(100)
      .meta(hint({ title: "Percentage", when: { sell: ["percent"] } })),
    onFailure: z
      .enum(["continue", "stop"])
      .default("continue")
      .meta(
        hint({
          title: "If a sale fails",
          labels: { continue: "Sell the others", stop: "Stop the run" },
        }),
      ),
    slippagePct: slippageField,
    deadlineSeconds: deadlineField,
    waitForConfirmations: confirmationsField,
  }),
  pins: ({ sell }) => ({
    inputs: {
      exec: pin.exec(),
      wallet: pin.wallet({ label: "From wallet" }),
      ...(sell === "percent"
        ? { tokens: pin.tokenList({ label: "Tokens" }) }
        : { amounts: pin.amountList({ label: "Amounts to sell" }) }),
      receive: pin.token({ label: "Receive", optional: true }),
      chain: pin.chain({ label: "Network", optional: true }),
    },
    outputs: {
      exec: pin.exec(),
      received: pin.amount({ label: "Total received" }),
      sold: pin.number({ label: "Sold" }),
      failed: pin.number({ label: "Failed" }),
      failedTokens: pin.tokenList({ label: "Failed tokens" }),
      summary: pin.string({ label: "Summary" }),
    },
  }),
  sideEffect: "onchain-write",
  timeoutMs: TIMEOUT_MS,
  run: async ({ inputs, config, ctx }) => {
    const chain = chainOrDefault(inputs.chain as ChainRef | undefined, ctx);
    const receive = (inputs.receive as TokenRef | undefined) ?? nativeToken(chain.key);
    const sales = salesOf(inputs.tokens, inputs.amounts, config.percent);
    if (sales.length > MAX_SALES) {
      throw new HiloError(
        "bad-value",
        `A batch sells at most ${String(MAX_SALES)} tokens, and this list has ${String(sales.length)}. Filter it, or sell it in parts.`,
      );
    }
    const outcomes =
      sales.length === 0
        ? []
        : await ctx.dex.sellBatch({
            wallet: inputs.wallet as WalletRef,
            sales,
            receive,
            chain,
            slippagePct: config.slippagePct,
            deadlineSeconds: config.deadlineSeconds,
            confirmations: config.waitForConfirmations,
            stopOnFailure: config.onFailure === "stop",
          });

    let total = 0n;
    let sold = 0;
    const failedTokens: TokenRef[] = [];
    let firstFailure: string | undefined;
    for (const [i, { token }] of sales.entries()) {
      const outcome = outcomes[i] ?? { status: "skipped" };
      if (outcome.status === "sold") {
        total += outcome.received.raw;
        sold += 1;
        ctx.log("info", `${token.symbol}: sold for ${formatAmount(outcome.received)}.`);
      } else if (outcome.status === "failed") {
        failedTokens.push(token);
        firstFailure ??= `${token.symbol}: ${outcome.reason}`;
        ctx.log("warn", `${token.symbol}: not sold. ${outcome.reason}`);
      } else {
        ctx.log(
          "info",
          `${token.symbol}: ${config.onFailure === "stop" && firstFailure !== undefined ? "not sold, because an earlier sale failed" : "nothing to sell"}.`,
        );
      }
    }
    const received = amountOf(total, receive);
    const failed = failedTokens.length;
    const summary =
      sales.length === 0
        ? "Nothing to sell"
        : `Sold ${String(sold)} of ${String(sales.length)} for ${formatAmount(received)}`;
    if (firstFailure !== undefined && config.onFailure === "stop") {
      throw new HiloError("node-failed", `${summary}, then stopped. ${firstFailure}`);
    }
    const said = `${summary}. ${String(failed)} failed.`;
    ctx.log(failed === 0 ? "info" : "warn", said);
    return { outputs: { received, sold, failed, failedTokens, summary: said } };
  },
});

/** A token listed twice would sell its percentage twice, so those count once. */
function salesOf(tokens: unknown, amounts: unknown, percent: number): Sale[] {
  if (Array.isArray(amounts)) {
    return (amounts as Amount[]).map((amount) => ({ token: amount.token, sell: { amount } }));
  }
  const unique = new Map((tokens as TokenRef[]).map((token) => [tokenKey(token), token]));
  return [...unique.values()].map((token) => ({ token, sell: { percent } }));
}
