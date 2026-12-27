import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";
import { ONCHAIN_TIMEOUT_MS, chainOrDefault, confirmationsField } from "../shared/values";

export const graduateTokenNode = defineNode({
  type: "token.graduate",
  title: "Graduate Token",
  category: "tokens",
  description:
    "Moves a launchpad token whose curve sold out to its exchange. Any wallet can do it. On a real network the launchpad usually does it first; on a fork nobody else will.",
  example: "Graduate TEST once Token Status says it is waiting.",
  inputs: {
    exec: pin.exec(),
    wallet: pin.wallet({ label: "Paid by" }),
    token: pin.token({ label: "Token" }),
    chain: pin.chain({ label: "Network", optional: true }),
  },
  outputs: { exec: pin.exec(), txHash: pin.txHash({ label: "Tx hash" }) },
  config: z.object({ waitForConfirmations: confirmationsField }),
  sideEffect: "onchain-write",
  offOnMainnet: true,
  timeoutMs: ONCHAIN_TIMEOUT_MS,
  run: async ({ inputs: { wallet, token, chain }, config, ctx }) => ({
    outputs: {
      txHash: await ctx.tokens.graduate({
        wallet,
        token,
        chain: chainOrDefault(chain, ctx),
        confirmations: config.waitForConfirmations,
      }),
    },
  }),
});
