import { findChain, type ChainInfo } from "@hilo/graph";

export interface MainnetGate {
  /** What a network still needs in `.env` before Hilo can write to it, if anything. */
  readonly writeProblem?: (chainKey: string) => string | undefined;
}

/**
 * Why nothing may be written to this network, or undefined. Checked before anything is simulated or
 * asked, so nobody approves a transaction that would be refused afterwards.
 */
export function networkRefusal(chain: ChainInfo, gate: MainnetGate): string | undefined {
  return chain.network === "mainnet" ? gate.writeProblem?.(chain.key) : undefined;
}

export function onMainnet(chainKey: string): boolean {
  return findChain(chainKey)?.network === "mainnet";
}
