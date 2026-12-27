import { HiloError, defineNode } from "@hilo/engine";
import { nativeToken, numberToDecimal, parseAmount, pin } from "@hilo/graph";
import { z } from "zod";
import { hint } from "../shared/hints";
import { ONCHAIN_TIMEOUT_MS, chainOrDefault, confirmationsField } from "../shared/values";

/** Each try can take until its blockhash expires, a minute or two. */
const TIMEOUT_MS = 2 * ONCHAIN_TIMEOUT_MS;

export const bundleNode = defineNode({
  type: "action.bundle",
  title: "Bundle",
  category: "actions",
  description:
    "Sends the transactions of the blocks on its Transactions output together, in order: all of them land in the same block, or none does. From one or several of your Solana wallets, up to 5.",
  example: "Buy with two wallets in the same block, or with neither.",
  inputs: {
    exec: pin.exec(),
    chain: pin.chain({ label: "Network", optional: true }),
  },
  outputs: {
    transactions: pin.exec({ label: "Transactions" }),
    completed: pin.exec({ label: "Completed" }),
    failed: pin.exec({ label: "Failed" }),
    count: pin.number({ label: "Count" }),
    reason: pin.string({ label: "Why it failed" }),
  },
  config: z.object({
    tip: z
      .number()
      .min(0.000001, "The smallest tip Jito takes is 0.000001 SOL.")
      .max(1, "A tip above 1 SOL is refused.")
      .default(0.001)
      .meta(hint({ title: "Tip (SOL)" })),
    tries: z
      .number()
      .int()
      .min(1)
      .max(5)
      .default(2)
      .meta(hint({ title: "Tries, if it does not land" })),
    waitForConfirmations: confirmationsField,
  }),
  flow: { kind: "bundle", body: "transactions", completed: "completed", failed: "failed" },
  sideEffect: "onchain-write",
  offOnMainnet: true,
  timeoutMs: TIMEOUT_MS,
  run: async ({ inputs, config, ctx }) => {
    const chain = chainOrDefault(inputs.chain, ctx);
    if (chain.family !== "solana") {
      throw new HiloError("bad-value", "Bundle needs a Solana network.");
    }
    const result = await ctx.bundle.send({
      tip: parseAmount(numberToDecimal(config.tip), nativeToken(chain.key)),
      tries: config.tries,
      confirmations: config.waitForConfirmations,
    });
    const { count } = result;
    if (!result.landed) {
      ctx.log("warn", `The bundle did not land, so nothing happened. ${result.reason}`);
      return { outputs: { count, reason: result.reason }, next: "failed" };
    }
    ctx.log("info", `The bundle landed: ${String(count)} transactions.`);
    return { outputs: { count, reason: "" }, next: "completed" };
  },
});
