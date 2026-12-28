import {
  ChainError,
  NATIVE_USD_FEEDS,
  V3_DEXES,
  type ChainClients,
  type SolanaClients,
} from "@hilo/chain";
import { STABLECOINS } from "@hilo/graph";
import { parseEther } from "viem";
import { describe, expect, it, vi } from "vitest";
import { Dollars } from "./dollars";
import type { Ratio } from "./solana-prices";

const NOW = 1_798_000_000_000;
const MINT = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const UNKNOWN = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";

interface Feed {
  readonly answer?: bigint;
  readonly ageSeconds?: number;
  readonly description?: string;
  readonly decimals?: number;
}

function setUp(feed: Feed | "down" = {}, solanaUsd?: Ratio) {
  const read = vi.fn(({ functionName, address }: { functionName: string; address: string }) => {
    if (feed === "down") {
      return Promise.reject(new ChainError("The RPC is down."));
    }
    const real = Object.values(NATIVE_USD_FEEDS).find((each) => each.address === address);
    const updated = BigInt(NOW / 1_000 - (feed.ageSeconds ?? 60));
    const answers: Record<string, unknown> = {
      description: feed.description ?? real?.description,
      decimals: feed.decimals ?? 8,
      // 1,534.65 dollars.
      latestRoundData: [1n, feed.answer ?? 153_465_000_000n, updated, updated, 1n],
    };
    return Promise.resolve(answers[functionName]);
  });
  const clock = { now: NOW };
  const dollars = new Dollars({
    chains: {
      config: (key: string) => ({ name: key }),
      rpc: (_key: string, _what: string, use: (client: unknown) => Promise<unknown>) =>
        use({ readContract: read }),
    } as unknown as ChainClients,
    solana: {
      describeToken: (_key: string, token: string) =>
        Promise.resolve({ token: { decimals: token === "native" ? 9 : 6 } }),
    } as unknown as SolanaClients,
    prices: { highestUsd: () => Promise.resolve(solanaUsd) },
    now: () => clock.now,
  });
  const value = (chain: string, ...amounts: [string, bigint][]) =>
    dollars.valueOf(chain, new Map(amounts));
  return { value, read, clock };
}

describe("what leaves a wallet, in dollars (ADR-0028 §C2)", () => {
  it("values the coin and its wrapped form by the network's feed", async () => {
    const { value } = setUp();
    expect(await value("base", ["native", parseEther("0.01")])).toBe(15_346_500n);
    const weth = V3_DEXES.base?.wrappedNative.toLowerCase() ?? "";
    expect(await value("base", [weth, parseEther("0.01")])).toBe(15_346_500n);
  });

  it("has a feed for the coin of every EVM mainnet", async () => {
    const { value } = setUp();
    for (const chain of ["ethereum", "base", "arbitrum", "optimism", "polygon", "bnb"]) {
      expect(await value(chain, ["native", parseEther("1")]), chain).toBe(1_534_650_000n);
    }
  });

  it("counts a stablecoin as one dollar, with the decimals it has there", async () => {
    const { value, read } = setUp("down");
    expect(await value("base", [STABLECOINS.base?.address ?? "", 5_000_000n])).toBe(5_000_000n);
    expect(await value("bnb", [STABLECOINS.bnb?.address ?? "", parseEther("5")])).toBe(5_000_000n);
    expect(await value("solana", [STABLECOINS.solana?.address ?? "", 5_000_000n])).toBe(5_000_000n);
    expect(read).not.toHaveBeenCalled();
  });

  it("adds everything up, and rounds up", async () => {
    const { value } = setUp();
    const usdc = STABLECOINS.base?.address.toLowerCase() ?? "";
    expect(await value("base", ["native", parseEther("0.01")], [usdc, 1_000_000n])).toBe(
      16_346_500n,
    );
    expect(await value("base", ["native", 1n])).toBe(1n);
    expect(await value("base", ["native", 0n])).toBe(0n);
  });

  it("has no value when any part of it has no price", async () => {
    const { value } = setUp();
    expect(await value("base", ["native", 1n], [UNKNOWN, 1n])).toEqual({ missing: UNKNOWN });
  });

  it.each<[string, Feed | "down"]>([
    ["cannot be read", "down"],
    ["is older than the feed allows", { ageSeconds: 2 * 1_200 + 1 }],
    ["is zero", { answer: 0n }],
    ["is negative", { answer: -1n }],
    ["comes from another feed", { description: "BTC / USD" }],
    ["has other decimals", { decimals: 18 }],
  ])("has no value when the price %s", async (_why, feed) => {
    expect(await setUp(feed).value("base", ["native", 1n])).toEqual({ missing: "ETH" });
  });

  it("accepts a price up to two of the feed's heartbeats old", async () => {
    expect(await setUp({ ageSeconds: 2 * 1_200 }).value("base", ["native", 1n])).toBe(1n);
  });

  it("values Solana's tokens by the higher price there is", async () => {
    const { value } = setUp({}, { num: 25n, den: 2n });
    expect(await value("solana", ["native", 1_000_000_000n])).toBe(12_500_000n);
    expect(await value("solana", [MINT, 2_000_000n])).toBe(25_000_000n);
    expect(await setUp().value("solana", ["native", 1n])).toEqual({ missing: "SOL" });
  });

  it("asks again after a few seconds, not each time", async () => {
    const { value, read, clock } = setUp();
    await value("base", ["native", 1n]);
    await value("base", ["native", 2n]);
    expect(read).toHaveBeenCalledTimes(3);
    clock.now += 11_000;
    await value("base", ["native", 1n]);
    expect(read).toHaveBeenCalledTimes(6);
  });
});
