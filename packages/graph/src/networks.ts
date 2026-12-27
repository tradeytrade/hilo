import { findChain, type ChainFamily, type ChainInfo, type ChainKey } from "./chains";

/** What a person picks: "Arbitrum". The mode decides which version of it a script runs on. */
export interface Network {
  readonly key: string;
  readonly name: string;
  readonly family: ChainFamily;
  /** Its local fork, public testnet and mainnet, where Hilo has them. */
  readonly fork?: ChainKey;
  readonly testnet?: ChainKey;
  readonly mainnet?: ChainKey;
  /**
   * How many of its coin stand for one ETH or BNB in default amounts (limits, play money, templates),
   * so that a default means something similar everywhere. 1 POL is worth a few cents.
   */
  readonly coinScale: number;
  /** Where swaps run on it. `packages/chain` holds its contracts. */
  readonly exchange: "Uniswap V3" | "PancakeSwap V3" | "Jupiter";
}

/** Chains where that exchange has no deployment (ADR-0024). */
const WITHOUT_EXCHANGE: ReadonlySet<string> = new Set<ChainKey>(["polygon-amoy"]);

/** In the order the editor lists them (ADR-0024). */
export const NETWORKS = [
  {
    key: "base",
    name: "Base",
    family: "evm",
    fork: "anvil-base-fork",
    testnet: "base-sepolia",
    mainnet: "base",
    coinScale: 1,
    exchange: "Uniswap V3",
  },
  {
    key: "arbitrum",
    name: "Arbitrum",
    family: "evm",
    fork: "anvil-arbitrum-fork",
    testnet: "arbitrum-sepolia",
    mainnet: "arbitrum",
    coinScale: 1,
    exchange: "Uniswap V3",
  },
  {
    key: "optimism",
    name: "Optimism",
    family: "evm",
    fork: "anvil-optimism-fork",
    testnet: "op-sepolia",
    mainnet: "optimism",
    coinScale: 1,
    exchange: "Uniswap V3",
  },
  {
    key: "polygon",
    name: "Polygon",
    family: "evm",
    fork: "anvil-polygon-fork",
    testnet: "polygon-amoy",
    mainnet: "polygon",
    coinScale: 1_000,
    exchange: "Uniswap V3",
  },
  {
    key: "bnb",
    name: "BNB Chain",
    family: "evm",
    fork: "anvil-bnb-fork",
    testnet: "bnb-testnet",
    mainnet: "bnb",
    coinScale: 1,
    exchange: "PancakeSwap V3",
  },
  {
    key: "ethereum",
    name: "Ethereum",
    family: "evm",
    testnet: "sepolia",
    mainnet: "ethereum",
    coinScale: 1,
    exchange: "Uniswap V3",
  },
  {
    key: "solana",
    name: "Solana",
    family: "solana",
    fork: "solana-fork",
    testnet: "solana-devnet",
    mainnet: "solana",
    coinScale: 1,
    exchange: "Jupiter",
  },
] as const satisfies readonly Network[];

export type NetworkKey = (typeof NETWORKS)[number]["key"];
export const NETWORK_KEYS = NETWORKS.map((network) => network.key) as [NetworkKey, ...NetworkKey[]];

/** The version of a network: what a mode runs on, and what a chain is. */
export type NetworkVersion = ChainInfo["network"];

/** Where scripts start, and what a family's scripts use when nothing else says. */
export const DEFAULT_NETWORK = { evm: "base", solana: "solana" } as const satisfies Record<
  ChainFamily,
  NetworkKey
>;

const BY_KEY: ReadonlyMap<string, Network & { readonly key: NetworkKey }> = new Map(
  NETWORKS.map((network) => [network.key, network]),
);

export function findNetwork(key: string): (Network & { readonly key: NetworkKey }) | undefined {
  return BY_KEY.get(key);
}

export function requireNetwork(key: NetworkKey): Network & { readonly key: NetworkKey } {
  const network = BY_KEY.get(key);
  if (network === undefined) {
    throw new Error(`Unknown network "${key}".`);
  }
  return network;
}

const BY_CHAIN: ReadonlyMap<string, Network & { readonly key: NetworkKey }> = new Map(
  NETWORKS.flatMap((network: Network & { readonly key: NetworkKey }) =>
    [network.fork, network.testnet, network.mainnet].flatMap((chain) =>
      chain === undefined ? [] : [[chain, network] as const],
    ),
  ),
);

/** The network a chain is a version of, by the chain's key or (EVM) ID. */
export function networkOfChain(
  keyOrId: string | number,
): (Network & { readonly key: NetworkKey }) | undefined {
  const chain = findChain(keyOrId);
  return chain === undefined ? undefined : BY_CHAIN.get(chain.key);
}

/** The chain a network is in a version, or undefined: Ethereum has no local fork in Hilo. */
export function versionOf(network: NetworkKey, version: NetworkVersion): ChainKey | undefined {
  return requireNetwork(network)[version];
}

/** The chain of a network in a version, or an error that says where it does exist. */
export function requireVersion(network: NetworkKey, version: NetworkVersion): ChainKey {
  const chain = versionOf(network, version);
  if (chain === undefined) {
    const { name } = requireNetwork(network);
    throw new Error(
      `${name} has no ${version === "fork" ? "local fork" : version} in Hilo. Choose another mode or another network.`,
    );
  }
  return chain;
}

/** The exchange swaps use on a chain, or undefined where there is none. */
export function exchangeOn(chain: string): Network["exchange"] | undefined {
  return WITHOUT_EXCHANGE.has(chain) ? undefined : networkOfChain(chain)?.exchange;
}

/** Why a swap cannot run on a chain without an exchange, and what to do instead. */
export function noExchangeMessage(chain: string): string {
  const network = networkOfChain(chain);
  const name = findChain(chain)?.name ?? chain;
  return `Hilo has no exchange on ${name}.${network?.fork === undefined ? "" : ` Use the ${network.name} fork to try swaps.`}`;
}

/** A default amount of the native coin, scaled to the network's coin: "0.001" is "1" on Polygon. */
export function scaledCoins(network: Pick<Network, "coinScale">, amount: number): string {
  // Defaults have few digits; rounding removes floating-point dust such as 10.000000000000002.
  return String(Number((amount * network.coinScale).toPrecision(12)));
}
