import * as viemChains from "viem/chains";

/** Default chain ID for the local Anvil fork (see docs/adr/0010-fork-chain-id.md). */
export const DEFAULT_FORK_CHAIN_ID = 31337;

/**
 * Chain IDs of Hilo's own forks (ADR-0024). viem lists the first as a local development chain, and
 * the others must never be in its list of production chains (tested).
 */
const LOCAL_DEV_CHAIN_IDS: ReadonlySet<number> = new Set([DEFAULT_FORK_CHAIN_ID]);

interface ChainLike {
  readonly id: number;
  readonly name: string;
  readonly testnet?: boolean | undefined;
}

function isChainLike(value: unknown): value is ChainLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "number" &&
    "name" in value &&
    typeof value.name === "string"
  );
}

/** Production (non-testnet) chains known to viem, by chain ID. */
const PRODUCTION_CHAINS: ReadonlyMap<number, string> = (() => {
  const map = new Map<number, string>();
  for (const chain of Object.values(viemChains as Record<string, unknown>)) {
    if (!isChainLike(chain) || chain.testnet === true || LOCAL_DEV_CHAIN_IDS.has(chain.id)) {
      continue;
    }
    if (!map.has(chain.id)) {
      map.set(chain.id, chain.name);
    }
  }
  return map;
})();

/** Returns the name of the production chain using this ID, or `undefined` if none is known. */
export function productionChainName(chainId: number): string | undefined {
  return PRODUCTION_CHAINS.get(chainId);
}

/**
 * Throws unless `chainId` is safe to use for a local fork. A fork must never reuse a production
 * chain ID: transactions signed on the fork would then be valid, replayable transactions on the
 * real network.
 */
export function assertSafeForkChainId(chainId: number): void {
  if (!Number.isSafeInteger(chainId) || chainId <= 0) {
    throw new Error(`Fork chain ID must be a positive integer, got ${String(chainId)}.`);
  }
  const name = productionChainName(chainId);
  if (name !== undefined) {
    throw new Error(
      `Fork chain ID ${String(chainId)} belongs to the production network "${name}". ` +
        `Signatures made on the fork could be replayed there. Use ${String(DEFAULT_FORK_CHAIN_ID)} instead.`,
    );
  }
}
