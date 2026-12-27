import { defineNode } from "@hilo/engine";
import { chainKeyOf, formatAmount, nativeToken, pin } from "@hilo/graph";
import { NoConfig } from "../shared/values";

export const tokenPriceNode = defineNode({
  type: "data.tokenPrice",
  title: "Token Price",
  category: "data",
  description:
    "What one whole token is worth in another token. Without In it uses the native coin of the same network. Source says where the price came from: on Solana Pyth's on-chain feeds, a launchpad's bonding curve or pool, or Jupiter when nothing on chain knows; on EVM the exchange's quote. While a price cannot be read, the block waits and tries again.",
  example: "Price of TEST in USDC.",
  inputs: {
    token: pin.token({ label: "Token" }),
    quote: pin.token({ label: "In", optional: true }),
  },
  outputs: {
    price: pin.amount({ label: "Price" }),
    source: pin.string({ label: "Source" }),
  },
  config: NoConfig,
  sideEffect: "read",
  run: async ({ inputs: { token, quote }, ctx }) => {
    const { amount, source, ageSeconds } = await ctx.dex.price(
      token,
      quote ?? nativeToken(chainKeyOf(token)),
    );
    const age = ageSeconds === undefined ? "" : `, ${ageText(ageSeconds)} old`;
    ctx.log("info", `${token.symbol}: ${formatAmount(amount)} (${source}${age})`);
    return { outputs: { price: amount, source } };
  },
});

/** "40 s", "3 min", "2 h". */
function ageText(seconds: number): string {
  if (seconds < 90) {
    return `${String(Math.max(0, Math.round(seconds)))} s`;
  }
  if (seconds < 90 * 60) {
    return `${String(Math.round(seconds / 60))} min`;
  }
  return `${String(Math.round(seconds / 3600))} h`;
}
