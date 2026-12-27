import type {
  ChainRef,
  EvmChainRef,
  EvmTokenRef,
  SolanaChainRef,
  SolanaTokenRef,
  TokenRef,
} from "./values";

/** The two kinds of network Hilo knows. Each has its own keys, addresses and transactions. */
export const CHAIN_FAMILIES = ["evm", "solana"] as const;
export type ChainFamily = (typeof CHAIN_FAMILIES)[number];

/** How people call each family in messages. */
export const FAMILY_NAMES: Readonly<Record<ChainFamily, string>> = { evm: "EVM", solana: "Solana" };

interface ChainBase {
  readonly key: string;
  readonly name: string;
  readonly nativeSymbol: string;
  readonly nativeDecimals: number;
  readonly network: "fork" | "testnet" | "mainnet";
}

export interface EvmChainInfo extends ChainBase {
  readonly family: "evm";
  readonly chainId: number;
}

/** Solana clusters have no numeric chain ID: they are named by key (ADR-0022). */
export interface SolanaChainInfo extends ChainBase {
  readonly family: "solana";
  readonly key: "solana-fork" | "solana-devnet" | "solana";
}

export type ChainInfo = EvmChainInfo | SolanaChainInfo;

/**
 * Networks a script can name. Only identity lives here: RPC URLs and contract addresses belong to
 * `@hilo/chain`.
 */
export const KNOWN_CHAINS = [
  {
    family: "evm",
    key: "anvil-base-fork",
    chainId: 31337,
    name: "Base fork",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    network: "fork",
  },
  {
    family: "evm",
    key: "anvil-arbitrum-fork",
    chainId: 31338,
    name: "Arbitrum fork",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    network: "fork",
  },
  {
    family: "evm",
    key: "anvil-optimism-fork",
    chainId: 31339,
    name: "Optimism fork",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    network: "fork",
  },
  {
    family: "evm",
    key: "anvil-polygon-fork",
    chainId: 31340,
    name: "Polygon fork",
    nativeSymbol: "POL",
    nativeDecimals: 18,
    network: "fork",
  },
  {
    family: "evm",
    key: "anvil-bnb-fork",
    chainId: 31341,
    name: "BNB Chain fork",
    nativeSymbol: "BNB",
    nativeDecimals: 18,
    network: "fork",
  },
  {
    family: "evm",
    key: "base-sepolia",
    chainId: 84532,
    name: "Base Sepolia",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    network: "testnet",
  },
  {
    family: "evm",
    key: "arbitrum-sepolia",
    chainId: 421614,
    name: "Arbitrum Sepolia",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    network: "testnet",
  },
  {
    family: "evm",
    key: "op-sepolia",
    chainId: 11155420,
    name: "OP Sepolia",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    network: "testnet",
  },
  {
    family: "evm",
    key: "polygon-amoy",
    chainId: 80002,
    name: "Polygon Amoy",
    nativeSymbol: "POL",
    nativeDecimals: 18,
    network: "testnet",
  },
  {
    family: "evm",
    key: "bnb-testnet",
    chainId: 97,
    name: "BNB Chain Testnet",
    nativeSymbol: "tBNB",
    nativeDecimals: 18,
    network: "testnet",
  },
  {
    family: "evm",
    key: "sepolia",
    chainId: 11155111,
    name: "Ethereum Sepolia",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    network: "testnet",
  },
  {
    family: "evm",
    key: "base",
    chainId: 8453,
    name: "Base",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    network: "mainnet",
  },
  {
    family: "evm",
    key: "arbitrum",
    chainId: 42161,
    name: "Arbitrum One",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    network: "mainnet",
  },
  {
    family: "evm",
    key: "optimism",
    chainId: 10,
    name: "Optimism",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    network: "mainnet",
  },
  {
    family: "evm",
    key: "polygon",
    chainId: 137,
    name: "Polygon",
    nativeSymbol: "POL",
    nativeDecimals: 18,
    network: "mainnet",
  },
  {
    family: "evm",
    key: "bnb",
    chainId: 56,
    name: "BNB Chain",
    nativeSymbol: "BNB",
    nativeDecimals: 18,
    network: "mainnet",
  },
  {
    family: "evm",
    key: "ethereum",
    chainId: 1,
    name: "Ethereum",
    nativeSymbol: "ETH",
    nativeDecimals: 18,
    network: "mainnet",
  },
  {
    family: "solana",
    key: "solana-fork",
    name: "Solana fork",
    nativeSymbol: "SOL",
    nativeDecimals: 9,
    network: "fork",
  },
  {
    family: "solana",
    key: "solana-devnet",
    name: "Solana Devnet",
    nativeSymbol: "SOL",
    nativeDecimals: 9,
    network: "testnet",
  },
  {
    family: "solana",
    key: "solana",
    name: "Solana",
    nativeSymbol: "SOL",
    nativeDecimals: 9,
    network: "mainnet",
  },
] as const satisfies readonly ChainInfo[];

export type ChainKey = (typeof KNOWN_CHAINS)[number]["key"];
export type EvmChainKey = Extract<(typeof KNOWN_CHAINS)[number], { family: "evm" }>["key"];
export type SolanaChainKey = SolanaChainInfo["key"];
export const CHAIN_KEYS = KNOWN_CHAINS.map((chain) => chain.key);
export const SOLANA_CHAIN_KEYS = KNOWN_CHAINS.filter((chain) => chain.family === "solana").map(
  (chain) => chain.key,
) as [SolanaChainKey, ...SolanaChainKey[]];

export function findChain(idOrKey: number | string): ChainInfo | undefined {
  return (KNOWN_CHAINS as readonly ChainInfo[]).find(
    (chain) => chain.key === idOrKey || (chain.family === "evm" && chain.chainId === idOrKey),
  );
}

/**
 * The two seeds Hilo can hold (ADR-0028): one for local forks and testnets, and one for real money.
 * A wallet of one never signs for a network of the other.
 */
export const VAULT_KINDS = ["development", "mainnet"] as const;
export type VaultKind = (typeof VAULT_KINDS)[number];

/** Which vault's wallets a network uses. */
export function vaultOfNetwork(network: ChainInfo["network"]): VaultKind {
  return network === "mainnet" ? "mainnet" : "development";
}

/** Which vault's wallets a chain uses, by key or EVM chain ID. Undefined for an unknown chain. */
export function vaultOfChain(idOrKey: number | string): VaultKind | undefined {
  const chain = findChain(idOrKey);
  return chain === undefined ? undefined : vaultOfNetwork(chain.network);
}

/** The family of a network, by its key. */
export function familyOfKey(key: string): ChainFamily {
  return findChain(key)?.family ?? "evm";
}

/** The chain for a key or ID, or a readable error listing the valid ones. */
export function requireChain(idOrKey: number | string): ChainInfo {
  const chain = findChain(idOrKey);
  if (chain === undefined) {
    throw new Error(`Unknown network "${String(idOrKey)}". Use one of: ${CHAIN_KEYS.join(", ")}.`);
  }
  return chain;
}

export function chainRef(idOrKey: number | EvmChainKey): EvmChainRef;
export function chainRef(key: SolanaChainKey): SolanaChainRef;
export function chainRef(idOrKey: number | string): ChainRef;
export function chainRef(idOrKey: number | string): ChainRef {
  const chain = requireChain(idOrKey);
  return chain.family === "evm"
    ? ({ family: "evm", chainId: chain.chainId, key: chain.key } satisfies EvmChainRef)
    : ({ family: "solana", key: chain.key } satisfies SolanaChainRef);
}

export function nativeToken(idOrKey: number | EvmChainKey): EvmTokenRef;
export function nativeToken(key: SolanaChainKey): SolanaTokenRef;
export function nativeToken(idOrKey: number | string): TokenRef;
export function nativeToken(idOrKey: number | string): TokenRef {
  const chain = requireChain(idOrKey);
  const { nativeSymbol: symbol, nativeDecimals: decimals } = chain;
  return chain.family === "evm"
    ? { family: "evm", chainId: chain.chainId, address: "native", symbol, decimals }
    : { family: "solana", chain: chain.key, address: "native", symbol, decimals };
}

/** The key of the network a token or transaction lives on (EVM ones name it by chain ID). */
export function chainKeyOf(
  value:
    | { readonly family?: "evm" | undefined; readonly chainId: number }
    | { readonly family: "solana"; readonly chain: string },
): string {
  if (value.family === "solana") {
    return value.chain;
  }
  const chain = findChain(value.chainId);
  return chain?.key ?? String(value.chainId);
}

/** The family of the network a chain value names (EVM values may omit `family`). */
export function familyOfChain(chain: { readonly family?: ChainFamily | undefined }): ChainFamily {
  return chain.family ?? "evm";
}
