import { networkOfChain, type NetworkKey } from "@hilo/graph";
import { parseAbi, type Address } from "viem";
import type { ChainClients } from "./chain-clients";
import { ChainError } from "./errors";

/** One Chainlink data feed: what a network's coin is worth in US dollars. */
export interface UsdFeed {
  readonly address: Address;
  /** What the contract must call itself, and the decimals it must answer with. */
  readonly description: string;
  readonly decimals: number;
  /** It updates at least this often, in seconds. */
  readonly heartbeat: number;
}

const feed = (address: Address, heartbeat: number, description = "ETH / USD"): UsdFeed => ({
  address,
  description,
  decimals: 8,
  heartbeat,
});

/**
 * Source: https://docs.chain.link/data-feeds/price-feeds/addresses (each network's Mainnet table), and the
 * list that page is built from, `https://reference-data-directory.vercel.app/feeds-<file>.json`. Read
 * 2026-12-28, and each contract asked the same day for its pair, decimals and price (ADR-0028, "Price
 * feeds"). `mainnet-path.int.test.ts` asks again on a fork.
 */
export const NATIVE_USD_FEEDS: Partial<Record<NetworkKey, UsdFeed>> = {
  ethereum: feed("0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419", 3_600),
  // The "Standard Proxy": the docs also list an SVR one, whose updates may come a little later.
  base: feed("0x50015f8b17fb2C290Dde41fDc246ed0dcEE93a8b", 1_200),
  arbitrum: feed("0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612", 1_755),
  optimism: feed("0x13e3Ee699D1909E989722E753853AE30b17e08c5", 1_200),
  // Still named after the coin's old name; POL replaced MATIC one to one.
  polygon: feed("0xAB594600376Ec9fD91F8e885dADF0CE036862dE0", 27, "MATIC / USD"),
  bnb: feed("0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE", 27, "BNB / USD"),
};

const feedAbi = parseAbi([
  "function description() view returns (string)",
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

/** An update may take a few blocks to land, so a feed is late only after this long. */
const LEAST_MAX_AGE_S = 10 * 60;

export interface NativeUsdPrice {
  /** Dollars for one whole coin, times 10^decimals. */
  readonly answer: bigint;
  readonly decimals: number;
}

/**
 * A coin's price from its Chainlink feed. Every answer is checked: a contract that is not that feed,
 * a price of zero and one older than two of its heartbeats are errors, never a price.
 */
export async function nativeUsdPrice(
  chains: ChainClients,
  key: string,
  nowMs: number,
): Promise<NativeUsdPrice> {
  const { name } = chains.config(key);
  const network = networkOfChain(key);
  const expected = network === undefined ? undefined : NATIVE_USD_FEEDS[network.key];
  if (expected === undefined) {
    throw new ChainError(`Hilo knows no price feed on ${name}.`);
  }
  const { address, description, decimals, heartbeat } = expected;
  const [called, scale, [, answer, , updatedAt]] = await chains.rpc(
    key,
    "reading a price feed",
    (client) =>
      Promise.all([
        client.readContract({ address, abi: feedAbi, functionName: "description" }),
        client.readContract({ address, abi: feedAbi, functionName: "decimals" }),
        client.readContract({ address, abi: feedAbi, functionName: "latestRoundData" }),
      ]),
  );
  if (called !== description || scale !== decimals) {
    throw new ChainError(`The price feed on ${name} is not what Hilo expects.`);
  }
  const age = Math.floor(nowMs / 1_000) - Number(updatedAt);
  if (answer <= 0n || age > Math.max(2 * heartbeat, LEAST_MAX_AGE_S)) {
    throw new ChainError(`The price feed on ${name} has no current price.`);
  }
  return { answer, decimals };
}
