import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";
import {
  ONCHAIN_TIMEOUT_MS,
  chainOrDefault,
  confirmationsField,
  requirePositive,
} from "../shared/values";

export const transferNode = defineNode({
  type: "action.transfer",
  title: "Transfer",
  category: "actions",
  description: "Sends the native coin or an ERC-20 token from one wallet to another.",
  example: "Send 0.01 ETH from Main to Savings.",
  inputs: {
    exec: pin.exec(),
    from: pin.wallet({ label: "From" }),
    to: pin.wallet({ label: "To", accepts: ["address"] }),
    amount: pin.amount({ label: "Amount" }),
    chain: pin.chain({ label: "Network", optional: true }),
  },
  outputs: { exec: pin.exec(), txHash: pin.txHash({ label: "Tx hash" }) },
  config: z.object({ waitForConfirmations: confirmationsField }),
  sideEffect: "onchain-write",
  timeoutMs: ONCHAIN_TIMEOUT_MS,
  run: async ({ inputs: { from, to, amount, chain }, config, ctx }) => {
    requirePositive(amount, "The amount to transfer");
    const txHash = await ctx.chain.transfer({
      from,
      to: typeof to === "string" ? to : to.address,
      amount,
      chain: chainOrDefault(chain, ctx),
      confirmations: config.waitForConfirmations,
    });
    return { outputs: { txHash } };
  },
});
