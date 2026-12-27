import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";

export const forEachWalletNode = defineNode({
  type: "flow.forEachWallet",
  title: "For Each Wallet",
  category: "flow",
  description:
    "Runs the Each chain once per wallet, then Completed. With no wallets selected it uses all of them.",
  example: "Sweep the balance of every wallet to savings.",
  inputs: { exec: pin.exec() },
  outputs: {
    each: pin.exec({ label: "Each" }),
    completed: pin.exec({ label: "Completed" }),
    wallet: pin.wallet({ label: "Wallet", optional: true }),
    index: pin.number({ label: "Index" }),
  },
  config: z.object({ walletIds: z.array(z.string()).default([]) }),
  sideEffect: "read",
  flow: { kind: "loop", body: "each", completed: "completed" },
  run: async ({ config, ctx }) => {
    const wallets =
      config.walletIds.length === 0
        ? await ctx.wallets.list()
        : await Promise.all(config.walletIds.map((id) => ctx.wallets.get(id)));
    return {
      outputs: { wallet: undefined, index: wallets.length },
      iterations: wallets.map((wallet, index) => ({ wallet, index })),
    };
  },
});
