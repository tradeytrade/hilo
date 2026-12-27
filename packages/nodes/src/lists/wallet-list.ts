import { defineNode, HiloError } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";

export const walletListNode = defineNode({
  type: "list.wallets",
  title: "Wallet List",
  category: "lists",
  description: "Several of your wallets as a list: the ones you choose, or all of one network.",
  example: "Connect it to For Each to pay from every wallet.",
  inputs: {},
  outputs: { wallets: pin.walletList({ label: "Wallets" }) },
  config: z.object({
    use: z.enum(["chosen", "all EVM", "all Solana"]).default("chosen"),
    walletIds: z.array(z.string()).default([]),
  }),
  configProblems: (config) =>
    config.use === "chosen" && config.walletIds.length === 0
      ? ["Wallet List › Wallets is empty: choose at least one wallet, or use all of a network."]
      : [],
  configFamily: ({ use }) =>
    use === "chosen"
      ? undefined
      : { family: use === "all Solana" ? "solana" : "evm", setting: "Use" },
  sideEffect: "read",
  run: async ({ config, ctx }) => {
    if (config.use !== "chosen") {
      const family = config.use === "all Solana" ? "solana" : "evm";
      const wallets = await ctx.wallets.list();
      return {
        outputs: { wallets: wallets.filter((wallet) => (wallet.family ?? "evm") === family) },
      };
    }
    if (config.walletIds.length === 0) {
      throw new HiloError("node-failed", "Choose at least one wallet in the Wallet List block.");
    }
    return {
      outputs: { wallets: await Promise.all(config.walletIds.map((id) => ctx.wallets.get(id))) },
    };
  },
});
