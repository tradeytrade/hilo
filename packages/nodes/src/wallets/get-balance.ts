import { defineNode } from "@hilo/engine";
import { nativeToken, pin } from "@hilo/graph";
import { NoConfig, chainOrDefault } from "../shared/values";

export const getBalanceNode = defineNode({
  type: "wallet.getBalance",
  title: "Get Balance",
  category: "wallets",
  description:
    "Reads the current balance of a wallet or address. Without a token it reads the network's native coin.",
  example: "Compare the USDC balance with 10 USDC before buying.",
  inputs: {
    wallet: pin.wallet({ label: "Wallet", accepts: ["address"] }),
    token: pin.token({ label: "Token", optional: true }),
    chain: pin.chain({ label: "Network", optional: true }),
  },
  outputs: { balance: pin.amount({ label: "Balance" }) },
  config: NoConfig,
  sideEffect: "read",
  run: async ({ inputs: { wallet, token, chain }, ctx }) => ({
    outputs: {
      balance: await ctx.wallets.balanceOf(
        typeof wallet === "string" ? wallet : wallet.address,
        token ?? nativeToken(chainOrDefault(chain, ctx).key),
      ),
    },
  }),
});
