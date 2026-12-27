import { defineNode } from "@hilo/engine";
import { nativeToken, pin } from "@hilo/graph";
import { z } from "zod";
import {
  ONCHAIN_TIMEOUT_MS,
  chainOrDefault,
  confirmationsField,
  deadlineField,
  requirePositive,
  slippageField,
} from "../shared/values";

export const sellTokenNode = defineNode({
  type: "action.sellToken",
  title: "Sell Token",
  category: "actions",
  description:
    "Sells an exact amount of a token on a DEX. Without Receive it sells for the native coin.",
  example: "Sell 100 TEST for USDC.",
  inputs: {
    exec: pin.exec(),
    wallet: pin.wallet({ label: "From wallet" }),
    amount: pin.amount({ label: "Amount to sell" }),
    receive: pin.token({ label: "Receive", optional: true }),
    chain: pin.chain({ label: "Network", optional: true }),
  },
  outputs: {
    exec: pin.exec(),
    txHash: pin.txHash({ label: "Tx hash" }),
    received: pin.amount({ label: "Received" }),
  },
  config: z.object({
    slippagePct: slippageField,
    deadlineSeconds: deadlineField,
    waitForConfirmations: confirmationsField,
  }),
  sideEffect: "onchain-write",
  timeoutMs: ONCHAIN_TIMEOUT_MS,
  run: async ({ inputs, config, ctx }) => {
    requirePositive(inputs.amount, "The amount to sell");
    const chain = chainOrDefault(inputs.chain, ctx);
    const { tx, received } = await ctx.dex.swap({
      wallet: inputs.wallet,
      spend: inputs.amount,
      receive: inputs.receive ?? nativeToken(chain.key),
      chain,
      slippagePct: config.slippagePct,
      deadlineSeconds: config.deadlineSeconds,
      confirmations: config.waitForConfirmations,
    });
    return { outputs: { txHash: tx, received } };
  },
});
