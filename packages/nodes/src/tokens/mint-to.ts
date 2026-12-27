import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";
import {
  ONCHAIN_TIMEOUT_MS,
  chainOrDefault,
  confirmationsField,
  requirePositive,
} from "../shared/values";

export const mintToNode = defineNode({
  type: "token.mintTo",
  title: "Mint To",
  category: "tokens",
  description:
    "Makes more of a Solana token you hold the mint authority of. Without To, they go to the same wallet.",
  example: "Mint another 500 GOLD to your Savings wallet.",
  inputs: {
    exec: pin.exec(),
    wallet: pin.wallet({ label: "Mint authority" }),
    amount: pin.amount({ label: "Amount" }),
    to: pin.address({ label: "To", optional: true }),
    chain: pin.chain({ label: "Network", optional: true }),
  },
  outputs: { exec: pin.exec(), txHash: pin.txHash({ label: "Tx hash" }) },
  config: z.object({ waitForConfirmations: confirmationsField }),
  sideEffect: "onchain-write",
  offOnMainnet: true,
  timeoutMs: ONCHAIN_TIMEOUT_MS,
  run: async ({ inputs: { wallet, amount, to, chain }, config, ctx }) => {
    requirePositive(amount, "The amount to mint");
    const txHash = await ctx.tokens.mintTo({
      wallet,
      to: to ?? wallet.address,
      amount,
      chain: chainOrDefault(chain, ctx),
      confirmations: config.waitForConfirmations,
    });
    return { outputs: { txHash } };
  },
});
