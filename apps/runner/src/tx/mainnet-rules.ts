import { MAINNET_OFF } from "@hilo/chain";
import { findChain, type ChainInfo } from "@hilo/graph";

export interface MainnetGate {
  /** Whether mainnet is on now. Forks and testnets may always be written to. */
  readonly mainnetIsOn: () => boolean;
  /** What a network still needs in `.env` before Hilo can write to it, if anything. */
  readonly writeProblem?: (chainKey: string) => string | undefined;
}

/**
 * Why nothing may be written to this network, or undefined. Checked before anything is simulated or
 * asked, so nobody approves a transaction that would be refused afterwards.
 */
export function networkRefusal(chain: ChainInfo, gate: MainnetGate): string | undefined {
  if (chain.network !== "mainnet") {
    return undefined;
  }
  return gate.mainnetIsOn() ? gate.writeProblem?.(chain.key) : MAINNET_OFF;
}

export function onMainnet(chainKey: string): boolean {
  return findChain(chainKey)?.network === "mainnet";
}
