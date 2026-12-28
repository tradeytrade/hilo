import { V3_DEXES, nativeUsdPrice, type ChainClients, type SolanaClients } from "@hilo/chain";
import {
  STABLECOINS,
  SolanaAddressSchema,
  findChain,
  nativeToken,
  type ChainKey,
  type SolanaChainKey,
} from "@hilo/graph";
import { PRICE_TTL_MS, type Ratio, type SolanaPrices } from "./solana-prices";

/** Millionths of a dollar, rounded up; or the token nothing knows a price for. */
export type DollarValue = bigint | { readonly missing: string };

const MICRO = 1_000_000n;
const ONE_DOLLAR: Ratio = { num: 1n, den: 1n };

interface Priced {
  /** Dollars for one whole token. */
  readonly usd: Ratio;
  readonly decimals: number;
}

const same = (a: string, b: string): boolean =>
  a.startsWith("0x") ? a.toLowerCase() === b.toLowerCase() : a === b;

/**
 * What tokens are worth in US dollars, for the daily cap of "Auto-approve everything" (ADR-0028
 * §C2) and nothing else: it can only stop an automatic signature. So where there is doubt the
 * higher value counts, and a token without a current price has none.
 */
export class Dollars {
  readonly #kept = new Map<
    string,
    { readonly at: number; readonly priced: Promise<Priced | undefined> }
  >();

  constructor(
    private readonly o: {
      readonly chains: ChainClients;
      readonly solana: Pick<SolanaClients, "describeToken">;
      readonly prices: Pick<SolanaPrices, "highestUsd">;
      readonly now?: () => number;
    },
  ) {}

  /** The value of all of these together: base units by token (`native`, an address or a mint). */
  async valueOf(chain: string, amounts: ReadonlyMap<string, bigint>): Promise<DollarValue> {
    const entries = [...amounts].filter(([, amount]) => amount > 0n);
    const priced = await Promise.all(entries.map(([token]) => this.#priced(chain, token)));
    let total = 0n;
    for (const [at, [token, amount]] of entries.entries()) {
      const found = priced[at];
      if (found === undefined || found.usd.num <= 0n) {
        return { missing: token === "native" ? nativeToken(chain).symbol : token };
      }
      const over = found.usd.den * 10n ** BigInt(found.decimals);
      total += (amount * found.usd.num * MICRO + over - 1n) / over;
    }
    return total;
  }

  #priced(chain: string, token: string): Promise<Priced | undefined> {
    const now = (this.o.now ?? Date.now)();
    const key = `${chain}:${token}`;
    const kept = this.#kept.get(key);
    if (kept !== undefined && now - kept.at < PRICE_TTL_MS) {
      return kept.priced;
    }
    // Whatever went wrong, there is no price: the usual dialog asks instead.
    const priced = this.#read(chain, token, now).catch(() => undefined);
    this.#kept.set(key, { at: now, priced });
    return priced;
  }

  async #read(chain: string, token: string, now: number): Promise<Priced | undefined> {
    const info = findChain(chain);
    if (info === undefined) {
      return undefined;
    }
    const key = info.key as ChainKey;
    const stable = STABLECOINS[key];
    if (stable !== undefined && same(stable.address, token)) {
      return { usd: ONE_DOLLAR, decimals: stable.decimals };
    }
    if (info.family === "solana") {
      return this.#solana(info.key, token);
    }
    const wrapped = V3_DEXES[key]?.wrappedNative;
    if (token !== "native" && (wrapped === undefined || !same(wrapped, token))) {
      return undefined;
    }
    const { answer, decimals } = await nativeUsdPrice(this.o.chains, chain, now);
    return {
      usd: { num: answer, den: 10n ** BigInt(decimals) },
      decimals: nativeToken(chain).decimals,
    };
  }

  async #solana(chain: SolanaChainKey, token: string): Promise<Priced | undefined> {
    const mint = token === "native" ? token : SolanaAddressSchema.parse(token);
    const [usd, { token: info }] = await Promise.all([
      this.o.prices.highestUsd(chain, mint),
      this.o.solana.describeToken(chain, mint),
    ]);
    return usd === undefined ? undefined : { usd, decimals: info.decimals };
  }
}
