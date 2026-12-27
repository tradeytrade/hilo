import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";

export const removeWalletNode = defineNode({
  type: "wallet.remove",
  title: "Remove Wallet",
  category: "wallets",
  description:
    "Removes a wallet from Hilo if it holds nothing on any testnet or mainnet of its family, and no pending transaction, schedule or last-wallet rule keeps it. Nothing is destroyed: the seed still derives it, and Wallets › Removed wallets brings it back. Removed says whether it went, Reason says why or why not. In simulation it is removed from that simulation only.",
  example: "With For Each Wallet, remove every wallet that is empty.",
  inputs: { exec: pin.exec(), wallet: pin.wallet({ label: "Wallet" }) },
  outputs: {
    exec: pin.exec(),
    removed: pin.boolean({ label: "Removed" }),
    reason: pin.string({ label: "Reason" }),
  },
  config: z.object({}),
  sideEffect: "external",
  run: async ({ inputs, ctx }) => {
    const { removed, reason } = await ctx.wallets.remove(inputs.wallet);
    ctx.log("info", reason);
    return { outputs: { removed, reason } };
  },
});
