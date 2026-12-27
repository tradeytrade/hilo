import { KNOWN_CHAINS, type ChainInfo, type SolanaChainKey } from "@hilo/graph";

/** How a Solana RPC proves which cluster it serves, before Hilo uses it. */
export type SolanaIdentity =
  /** A public cluster: its genesis hash. */
  | { readonly kind: "genesis"; readonly hash: string }
  /**
   * A local Surfpool. A mainnet fork reports mainnet's genesis hash, so that cannot tell the two
   * apart; Surfpool's own `surfnet_getSurfnetInfo` method can (a real cluster has no such method).
   */
  | { readonly kind: "surfpool" };

export interface SolanaRpcConfig {
  readonly key: SolanaChainKey;
  readonly name: string;
  readonly network: ChainInfo["network"];
  /** Environment variable that overrides the RPC URL. */
  readonly envVar: string;
  readonly defaultUrl: string;
  readonly identity: SolanaIdentity;
  /** `?cluster=…` for explorer.solana.com; a local RPC is shown as a custom cluster. */
  readonly explorerCluster: "mainnet" | "devnet" | "custom";
  /** Whether Jupiter swaps are allowed: it routes over mainnet pools, so not on devnet. */
  readonly swaps: boolean;
}

/**
 * Devnet's genesis hash, read with `getGenesisHash` from https://api.devnet.solana.com on
 * 2026-12-17. A devnet RPC that answers anything else is refused.
 */
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

/**
 * Solana mainnet's genesis hash, read with `getGenesisHash` from https://api.mainnet-beta.solana.com
 * and https://solana-rpc.publicnode.com on 2026-12-21. An RPC that answers anything else is refused.
 */
export const MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

/**
 * Networks the runner may talk to: the local Surfpool, devnet and, only with
 * HILO_ENABLE_MAINNET=true (see `SolanaClients.config`), mainnet.
 */
const RPC: Partial<Record<SolanaChainKey, Omit<SolanaRpcConfig, "key" | "name" | "network">>> = {
  "solana-fork": {
    envVar: "HILO_SOLANA_FORK_RPC_URL",
    defaultUrl: "http://127.0.0.1:8899",
    identity: { kind: "surfpool" },
    explorerCluster: "custom",
    swaps: true,
  },
  "solana-devnet": {
    envVar: "SOLANA_DEVNET_RPC_URL",
    defaultUrl: "https://api.devnet.solana.com",
    identity: { kind: "genesis", hash: DEVNET_GENESIS_HASH },
    explorerCluster: "devnet",
    swaps: false,
  },
  solana: {
    // The fork reads from the same one.
    envVar: "SOLANA_MAINNET_RPC_URL",
    defaultUrl: "https://api.mainnet-beta.solana.com",
    identity: { kind: "genesis", hash: MAINNET_GENESIS_HASH },
    explorerCluster: "mainnet",
    swaps: true,
  },
};

export function solanaRpcConfig(key: string): SolanaRpcConfig | undefined {
  const chain = KNOWN_CHAINS.find((known) => known.key === key && known.family === "solana");
  if (chain?.family !== "solana") {
    return undefined;
  }
  const rpc = RPC[chain.key];
  return rpc === undefined
    ? undefined
    : { key: chain.key, name: chain.name, network: chain.network, ...rpc };
}

export function supportedSolanaChains(): SolanaRpcConfig[] {
  return KNOWN_CHAINS.flatMap((chain) => {
    const config = solanaRpcConfig(chain.key);
    return config === undefined ? [] : [config];
  });
}

/**
 * Surfpool's blockhashes all start with this, and are never valid on a real cluster: a transaction
 * signed on the fork cannot be replayed on mainnet (checked against mainnet on 2026-12-17, the
 * Solana counterpart of ADR-0010). The pipeline refuses to sign a fork transaction without it.
 */
export const SURFPOOL_BLOCKHASH_PREFIX = "SURFNETxSAFEHASH";

/**
 * Whether a blockhash is fine to sign with on this network: Surfpool's own on the fork, and never
 * one of Surfpool's anywhere else. A mainnet fork reports mainnet's genesis hash, so this is also
 * what refuses a Surfpool set as the mainnet RPC (ADR-0028 §B2).
 */
export function isSafeBlockhash(config: SolanaRpcConfig, blockhash: string): boolean {
  return (config.identity.kind === "surfpool") === blockhash.startsWith(SURFPOOL_BLOCKHASH_PREFIX);
}

/** The explorer link of a transaction or an address. */
export function solanaExplorerUrl(
  config: SolanaRpcConfig,
  kind: "tx" | "address",
  id: string,
  rpcUrl: string,
): string {
  const cluster = {
    mainnet: "",
    devnet: "?cluster=devnet",
    custom: `?cluster=custom&customUrl=${encodeURIComponent(rpcUrl)}`,
  }[config.explorerCluster];
  return `https://explorer.solana.com/${kind}/${id}${cluster}`;
}
