import {
  HiloError,
  defineNode,
  endsBatch,
  type ExecutionContext,
  type Holding,
} from "@hilo/engine";
import {
  nativeToken,
  numberToDecimal,
  parseAmount,
  pin,
  tokenKey,
  type ChainRef,
} from "@hilo/graph";
import { z } from "zod";
import { hint } from "../shared/hints";
import { ONCHAIN_TIMEOUT_MS, chainOrDefault } from "../shared/values";

/** Prices asked for at once, for the minimum value. */
const PRICES_AT_ONCE = 4;

export const tokenHoldingsNode = defineNode({
  type: "list.holdings",
  title: "Token Holdings",
  category: "lists",
  description:
    "Every token a Solana wallet holds, with how much of each, except SOL. Filters leave out what you do not want to touch.",
  example: "List everything but USDC, then connect it to Sell Batch.",
  inputs: {
    wallet: pin.wallet({ label: "Wallet", accepts: ["address"] }),
    only: pin.tokenList({ label: "Only these", optional: true }),
    except: pin.tokenList({ label: "Except these", optional: true }),
    chain: pin.chain({ label: "Network", optional: true }),
  },
  outputs: {
    tokens: pin.tokenList({ label: "Tokens" }),
    amounts: pin.amountList({ label: "Amounts" }),
    count: pin.number({ label: "Count" }),
  },
  config: z.object({
    minValue: z
      .number()
      .min(0)
      .max(1_000_000)
      .default(0)
      .meta(hint({ title: "Minimum value (SOL, 0 = any)" })),
    hideCollectibles: z
      .boolean()
      .default(true)
      .meta(hint({ title: "Hide NFTs" })),
    hideFrozen: z
      .boolean()
      .default(true)
      .meta(hint({ title: "Hide frozen tokens" })),
  }),
  sideEffect: "read",
  timeoutMs: ONCHAIN_TIMEOUT_MS,
  run: async ({ inputs, config, ctx }) => {
    const chain = chainOrDefault(inputs.chain, ctx);
    const owner = typeof inputs.wallet === "string" ? inputs.wallet : inputs.wallet.address;
    const only = inputs.only && new Set(inputs.only.map(tokenKey));
    const except = new Set(inputs.except?.map(tokenKey));
    const wanted = (await ctx.tokens.holdings(owner, chain)).filter(
      ({ amount: { token }, frozen, collectible }) =>
        (only?.has(tokenKey(token)) ?? true) &&
        !except.has(tokenKey(token)) &&
        !(config.hideFrozen && frozen) &&
        !(config.hideCollectibles && collectible),
    );
    const kept =
      config.minValue === 0 ? wanted : await worthAtLeast(wanted, config.minValue, chain, ctx);
    const amounts = kept.map(({ amount }) => amount);
    return {
      outputs: { tokens: amounts.map(({ token }) => token), amounts, count: amounts.length },
    };
  },
});

/** Keeps what is worth enough. A token nobody can price is left out, and the console says so. */
async function worthAtLeast(
  holdings: readonly Holding[],
  minimum: number,
  chain: ChainRef,
  ctx: ExecutionContext,
): Promise<Holding[]> {
  const sol = nativeToken(chain.key);
  const least = parseAmount(numberToDecimal(minimum), sol).raw;
  const enough = async ({ amount }: Holding): Promise<boolean> => {
    try {
      const { amount: price } = await ctx.dex.price(amount.token, sol);
      return (amount.raw * price.raw) / 10n ** BigInt(amount.decimals) >= least;
    } catch (error) {
      if (!(error instanceof HiloError) || endsBatch(error)) {
        throw error;
      }
      ctx.log("info", `${amount.token.symbol}: left out, because it has no price.`);
      return false;
    }
  };
  const kept: Holding[] = [];
  for (let i = 0; i < holdings.length; i += PRICES_AT_ONCE) {
    const some = holdings.slice(i, i + PRICES_AT_ONCE);
    const verdicts = await Promise.all(some.map(enough));
    kept.push(...some.filter((_, at) => verdicts[at]));
  }
  return kept;
}
