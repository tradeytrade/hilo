import type { ChainInfo, SolanaChainKey } from "@hilo/graph";

/**
 * What spending limits and the 24-hour ledger are kept per: an EVM chain ID, or a Solana network's
 * key (Solana has no chain ID). EVM addresses are compared lowercase; Solana's base58 is
 * case-sensitive, so it is kept as it is.
 */
export type LedgerNetwork = number | SolanaChainKey;

/** The ledger's `network` column and the limits' key prefix. */
export function networkId(network: LedgerNetwork): string {
  return typeof network === "number" ? String(network) : network;
}

/** A wallet address or token as the ledger stores it. */
export function ledgerText(network: number | string, value: string): string {
  return typeof network === "number" || /^\d+$/.test(network) ? value.toLowerCase() : value;
}

/** What limits are kept per: the chain ID, or the key of a Solana network. */
export function ledgerNetwork(chain: ChainInfo): LedgerNetwork {
  return chain.family === "evm" ? chain.chainId : chain.key;
}
