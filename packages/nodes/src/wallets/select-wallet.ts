import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";

export const selectWalletNode = defineNode({
  type: "wallet.select",
  title: "Wallet",
  category: "wallets",
  description: "One of your wallets.",
  example: "Connect it to From in a Transfer.",
  inputs: {},
  outputs: { wallet: pin.wallet({ label: "Wallet" }) },
  config: z.object({ walletId: z.string().min(1, "Choose a wallet.") }),
  sideEffect: "read",
  run: async ({ config, ctx }) => ({
    outputs: { wallet: await ctx.wallets.get(config.walletId) },
  }),
});
