import { defineNode } from "@hilo/engine";
import { nativeToken, pin } from "@hilo/graph";
import { z } from "zod";

export const onBalanceChangeNode = defineNode({
  type: "trigger.onBalanceChange",
  title: "On Balance Change",
  category: "triggers",
  description:
    "Starts the script when a wallet's balance changes. The runner checks it periodically.",
  example: "Move incoming ETH to savings as soon as it arrives.",
  inputs: {
    wallet: pin.wallet({ label: "Wallet" }),
    token: pin.token({ label: "Token", optional: true }),
  },
  outputs: { exec: pin.exec(), balance: pin.amount({ label: "New balance" }) },
  config: z.object({ pollSeconds: z.number().int().min(5).max(86_400).default(60) }),
  sideEffect: "read",
  run: async ({ inputs, ctx }) => {
    const token = inputs.token ?? nativeToken(ctx.defaults.chain.key);
    return { outputs: { balance: await ctx.wallets.balanceOf(inputs.wallet.address, token) } };
  },
});
