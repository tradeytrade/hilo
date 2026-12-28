import {
  ChainError,
  PYTH_RECEIVER_PROGRAM,
  WRAPPED_SOL_MINT,
  decodePythPrice,
  isStable,
  pythAssetOf,
  pythFeedAccount,
  type JupiterClient,
  type PythAsset,
  type SolanaClients,
} from "@hilo/chain";
import { HiloError, RetryableError, type Price } from "@hilo/engine";
import type { SolanaChainKey, SolanaTokenRef } from "@hilo/graph";
import type { Launch } from "../tokens/launchpad";

/** A non-negative exact number: `num / den`. Money is never a float (ADR-0006). */
export interface Ratio {
  readonly num: bigint;
  readonly den: bigint;
}

/** A US dollar value and where it came from. */
interface Usd {
  readonly value: Ratio;
  readonly source: string;
  /** Seconds since its source last updated it, when known. */
  readonly ageSeconds: number | undefined;
}

/** Prices are shared for this long: a run asking ten times in a second asks the chain once. */
export const PRICE_TTL_MS = 10_000;
/** On a testnet a Pyth price older than this is not used: SOL and ETH update every minute. */
const PYTH_MAX_AGE_S = 10 * 60;
/** Stablecoins update about once an hour on devnet, and hardly move. */
const PYTH_STABLE_MAX_AGE_S = 3 * 60 * 60;
const LAMPORTS_PER_SOL = 1_000_000_000n;

/** "123.45", "1.2e-7": a decimal as Jupiter wrote it, exactly. */
export function ratioOf(text: string): Ratio {
  const match = /^(\d+)(?:\.(\d+))?(?:e([-+]?\d+))?$/i.exec(text);
  if (match === null) {
    throw new ChainError(`"${text}" is not a price.`);
  }
  const [, whole = "0", fraction = "", exponent = "0"] = match;
  let num = BigInt(whole + fraction);
  let den = 10n ** BigInt(fraction.length);
  const shift = Number(exponent);
  if (shift >= 0) {
    num *= 10n ** BigInt(shift);
  } else {
    den *= 10n ** BigInt(-shift);
  }
  return { num, den };
}

/** What `quoteDecimals` raw units of the quote one whole token is worth: x / q, rounded down. */
export function rawPrice(token: Ratio, quote: Ratio, quoteDecimals: number): bigint {
  if (quote.num === 0n) {
    throw new ChainError("The quote token has no price.");
  }
  return (token.num * quote.den * 10n ** BigInt(quoteDecimals)) / (token.den * quote.num);
}

export interface SolanaPricesOptions {
  readonly solana: Pick<SolanaClients, "accounts" | "config">;
  readonly jupiter: Pick<JupiterClient, "usdPrices">;
  /** The launchpad a token is from, if any (SwapRouter.launch). */
  readonly launch: (chainKey: SolanaChainKey, token: SolanaTokenRef) => Promise<Launch | undefined>;
  readonly now?: () => number;
}

/**
 * Prices on Solana, read on chain where possible: a launchpad's curve or pool for its tokens,
 * Pyth's feeds for SOL, USDC, USDT and ETH. Jupiter's price API is the last resort, and only on the
 * fork: its prices are mainnet's, which mean nothing for devnet tokens.
 */
export class SolanaPrices {
  readonly #o: SolanaPricesOptions;
  readonly #now: () => number;
  readonly #kept = new Map<string, { readonly at: number; readonly price: Promise<Price> }>();
  readonly #usd = new Map<
    string,
    { readonly at: number; readonly usd: Promise<Usd | undefined> }
  >();

  constructor(options: SolanaPricesOptions) {
    this.#o = options;
    this.#now = options.now ?? (() => Date.now());
  }

  /** What one whole `token` is worth in `quote`. Shared with every caller for PRICE_TTL_MS. */
  price(token: SolanaTokenRef, quote: SolanaTokenRef): Promise<Price> {
    const key = `${token.chain}:${token.address}:${quote.address}`;
    const kept = this.#kept.get(key);
    if (kept !== undefined && this.#now() - kept.at < PRICE_TTL_MS) {
      return kept.price;
    }
    const price = this.#price(token, quote);
    this.#kept.set(key, { at: this.#now(), price });
    // A failure is not kept: the next ask tries again.
    price.catch(() => this.#kept.delete(key));
    return price;
  }

  async #price(token: SolanaTokenRef, quote: SolanaTokenRef): Promise<Price> {
    const one = { raw: 10n ** BigInt(quote.decimals), decimals: quote.decimals, token: quote };
    if (sameToken(token, quote)) {
      return { amount: one, source: "same token" };
    }
    const chain = token.chain;
    try {
      // A launchpad's own price, in SOL: exact, and current on every network.
      const launch = await this.#o.launch(chain, token);
      const perToken = launch?.status.lamportsPerToken;
      if (launch !== undefined && perToken !== undefined) {
        const where = launch.status.phase === "curve" ? "bonding curve" : "pool";
        const inSol = { num: perToken, den: LAMPORTS_PER_SOL };
        if (quote.address === "native") {
          return { amount: { ...one, raw: perToken }, source: where };
        }
        const [sol, other] = await Promise.all([
          this.#usdOf(chain, "native"),
          this.#usdOf(chain, quote.address),
        ]);
        if (sol !== undefined && other !== undefined) {
          return this.#combine(
            { value: times(inSol, sol.value), source: where, ageSeconds: sol.ageSeconds },
            other,
            one,
          );
        }
      }
      const [usd, quoteUsd] = await Promise.all([
        this.#usdOf(chain, token.address),
        this.#usdOf(chain, quote.address),
      ]);
      if (usd !== undefined && quoteUsd !== undefined) {
        return this.#combine(usd, quoteUsd, one);
      }
      const missing = usd === undefined ? token.symbol : quote.symbol;
      throw new HiloError(
        "bad-value",
        this.#o.solana.config(chain).swaps
          ? `No price for ${missing}: no Pyth feed or launchpad knows it, and neither does Jupiter (it lists tokens traded in the last 7 days).`
          : `No price for ${missing} on ${this.#o.solana.config(chain).name}: only SOL, USDC, USDT, ETH (Pyth) and launchpad tokens have one there. Jupiter's prices are mainnet's, so Hilo uses them on the fork only.`,
      );
    } catch (error) {
      if (error instanceof HiloError) {
        throw error;
      }
      // A limit or a dropped answer: the block waits and asks again.
      throw new RetryableError(
        `Price of ${token.symbol} unavailable for now: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }

  #combine(token: Usd, quote: Usd, one: Price["amount"]): Price {
    const sources = [...new Set([token.source, quote.source].filter((s) => s !== "same token"))];
    const ages = [token.ageSeconds, quote.ageSeconds].filter((age) => age !== undefined);
    return {
      amount: { ...one, raw: rawPrice(token.value, quote.value, one.decimals) },
      source: sources.join(" + "),
      ...(ages.length === 0 ? {} : { ageSeconds: Math.max(...ages) }),
    };
  }

  /** A token's price in US dollars: Pyth, else Jupiter on the fork. Undefined if nobody knows. */
  #usdOf(chain: SolanaChainKey, mint: string): Promise<Usd | undefined> {
    const key = `${chain}:${mint === WRAPPED_SOL_MINT ? "native" : mint}`;
    const kept = this.#usd.get(key);
    if (kept !== undefined && this.#now() - kept.at < PRICE_TTL_MS) {
      return kept.usd;
    }
    const usd = this.#readUsd(chain, mint);
    this.#usd.set(key, { at: this.#now(), usd });
    usd.catch(() => this.#usd.delete(key));
    return usd;
  }

  /**
   * The higher of Pyth's and Jupiter's dollar price for one whole token, or the one there is. For
   * caps, where guessing low would let more through.
   */
  async highestUsd(chain: SolanaChainKey, mint: string): Promise<Ratio | undefined> {
    const asset = pythAssetOf(mint as Parameters<typeof pythAssetOf>[0]);
    const found = await Promise.allSettled([
      asset === undefined ? undefined : this.#pyth(chain, asset),
      this.#jupiter(chain, mint),
    ]);
    return found
      .flatMap((each) => (each.status === "fulfilled" && each.value ? [each.value.value] : []))
      .reduce<Ratio | undefined>(
        (best, next) =>
          best === undefined || next.num * best.den > best.num * next.den ? next : best,
        undefined,
      );
  }

  async #readUsd(chain: SolanaChainKey, mint: string): Promise<Usd | undefined> {
    const asset = pythAssetOf(mint as Parameters<typeof pythAssetOf>[0]);
    if (asset !== undefined) {
      const pyth = await this.#pyth(chain, asset);
      if (pyth !== undefined) {
        return pyth;
      }
    }
    return this.#jupiter(chain, mint);
  }

  async #jupiter(chain: SolanaChainKey, mint: string): Promise<Usd | undefined> {
    if (!this.#o.solana.config(chain).swaps) {
      return undefined;
    }
    const id = mint === "native" ? WRAPPED_SOL_MINT : mint;
    // A JupiterLimitedError goes up: the block waits and asks again.
    const found = (await this.#o.jupiter.usdPrices([id])).get(id);
    return found === undefined
      ? undefined
      : { value: ratioOf(found.usd), source: "Jupiter", ageSeconds: undefined };
  }

  /**
   * A Pyth feed, read from its account. On a testnet an old update is not used; on the fork its
   * age is reported, since Surfpool keeps what it first read from mainnet.
   */
  async #pyth(chain: SolanaChainKey, asset: PythAsset): Promise<Usd | undefined> {
    const [account] = await this.#o.solana.accounts(chain, [await pythFeedAccount(asset)]);
    if (account?.owner !== (PYTH_RECEIVER_PROGRAM as string)) {
      return undefined;
    }
    const decoded = decodePythPrice(account.data, asset);
    if (decoded === undefined) {
      return undefined;
    }
    const ageSeconds = Math.max(0, Math.round(this.#now() / 1_000 - decoded.publishTime));
    const fork = this.#o.solana.config(chain).identity.kind === "surfpool";
    if (!fork && ageSeconds > (isStable(asset) ? PYTH_STABLE_MAX_AGE_S : PYTH_MAX_AGE_S)) {
      return undefined;
    }
    const value =
      decoded.exponent >= 0
        ? { num: decoded.price * 10n ** BigInt(decoded.exponent), den: 1n }
        : { num: decoded.price, den: 10n ** BigInt(-decoded.exponent) };
    return { value, source: "Pyth", ageSeconds };
  }
}

function times(a: Ratio, b: Ratio): Ratio {
  return { num: a.num * b.num, den: a.den * b.den };
}

function sameToken(a: SolanaTokenRef, b: SolanaTokenRef): boolean {
  const norm = (address: string): string => (address === WRAPPED_SOL_MINT ? "native" : address);
  return norm(a.address) === norm(b.address);
}
