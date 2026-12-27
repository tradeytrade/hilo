import { MAINNET_OFF } from "@hilo/chain";
import { findChain, type ChainInfo } from "@hilo/graph";
import { MAINNET_LOCKED_MESSAGE, mainnetSendingLocked } from "./mainnet-lock";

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
  if (!gate.mainnetIsOn()) {
    return MAINNET_OFF;
  }
  return mainnetSendingLocked() ? MAINNET_LOCKED_MESSAGE : gate.writeProblem?.(chain.key);
}

export function onMainnet(chainKey: string): boolean {
  return findChain(chainKey)?.network === "mainnet";
}
