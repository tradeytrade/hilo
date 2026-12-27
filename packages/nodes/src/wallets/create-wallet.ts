import { defineNode } from "@hilo/engine";
import { CHAIN_FAMILIES, pin } from "@hilo/graph";
import { z } from "zod";

export const createWalletNode = defineNode({
  type: "wallet.create",
  title: "Create Wallet",
  category: "wallets",
  description:
    "Derives the next wallet of a family (EVM or Solana) from the seed phrase and gives it a label. Every run creates another one; to use the same wallet again, pick it in the block that needs it.",
  example: "Create a fresh Solana wallet labeled Savings and send SOL to it.",
  inputs: { exec: pin.exec(), label: pin.string({ label: "Label", defaultValue: "New wallet" }) },
  outputs: { exec: pin.exec(), wallet: pin.wallet({ label: "Wallet" }) },
  config: z.object({ family: z.enum(CHAIN_FAMILIES).default("evm") }),
  configFamily: (config) => ({ family: config.family, setting: "Family" }),
  sideEffect: "external",
  run: async ({ inputs, config, ctx }) => {
    const wallet = await ctx.wallets.create(inputs.label, config.family);
    ctx.log(
      "info",
      ctx.run.mode === "simulation"
        ? `Created "${wallet.label}" for this simulation only. It is not a real wallet.`
        : `Created "${wallet.label}" (${wallet.address}). It is in your Wallets tab.`,
    );
    return { outputs: { wallet } };
  },
});
