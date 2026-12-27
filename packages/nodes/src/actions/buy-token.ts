import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";
import {
  ONCHAIN_TIMEOUT_MS,
  chainOrDefault,
  confirmationsField,
  deadlineField,
  requirePositive,
  slippageField,
} from "../shared/values";

export const buyTokenNode = defineNode({
  type: "action.buyToken",
  title: "Buy Token",
  category: "actions",
  description: "Spends an exact amount to buy a token on a DEX. Approves only that amount.",
  example: "Buy TEST with 5 USDC, with at most 1 % slippage.",
  inputs: {
    exec: pin.exec(),
    wallet: pin.wallet({ label: "From wallet" }),
    token: pin.token({ label: "Token" }),
    amount: pin.amount({ label: "Amount to spend" }),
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
  run: async ({ inputs: { wallet, token, amount, chain }, config, ctx }) => {
    requirePositive(amount, "The amount to spend");
    const { tx, received } = await ctx.dex.swap({
      wallet,
      spend: amount,
      receive: token,
      chain: chainOrDefault(chain, ctx),
      slippagePct: config.slippagePct,
      deadlineSeconds: config.deadlineSeconds,
      confirmations: config.waitForConfirmations,
    });
    return { outputs: { txHash: tx, received } };
  },
});
