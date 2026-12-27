import { findChain, networkOfChain, type ChainInfo } from "@hilo/graph";
import { MAINNET_LOCKED_MESSAGE, mainnetSendingLocked } from "./mainnet-lock";

/** What only mainnet asks for on top of the limits (ADR-0028 §B4). */

/** Above this, a mainnet swap needs a typed "allow": it is how much worse than quoted it may end. */
export const MAX_SLIPPAGE_PCT = 3;
/** What to type for it. */
export const ALLOW_WORD = "allow";

export interface MainnetGate {
  /** Networks this pipeline may write to. Mainnet only with HILO_ENABLE_MAINNET=true. */
  readonly networks: readonly ChainInfo["network"][];
  /** What a network still needs in `.env` before Hilo can write to it, if anything. */
  readonly writeProblem?: (chainKey: string) => string | undefined;
}

/**
 * Why nothing may be written to this network, or undefined. Checked before anything is simulated or
 * asked, so nobody approves a transaction that would be refused afterwards.
 */
export function networkRefusal(chain: ChainInfo, gate: MainnetGate): string | undefined {
  if (!gate.networks.includes(chain.network)) {
    return `${chain.name} is not allowed here. Hilo writes to ${chain.network === "mainnet" ? "mainnet only with HILO_ENABLE_MAINNET=true in .env" : gate.networks.join(" and ")}.`;
  }
  if (chain.network !== "mainnet") {
    return undefined;
  }
  return mainnetSendingLocked() ? MAINNET_LOCKED_MESSAGE : gate.writeProblem?.(chain.key);
}

export function onMainnet(chainKey: string): boolean {
  return findChain(chainKey)?.network === "mainnet";
}

/** What to type for the first mainnet send of a tab: "base". Undefined on forks and testnets. */
export function networkWord(chainKey: string | undefined): string | undefined {
  return chainKey !== undefined && onMainnet(chainKey) ? networkOfChain(chainKey)?.key : undefined;
}

/** Why a swap needs the typed "allow", or undefined. */
export function slippageWarning(
  chainKey: string,
  slippagePct: number | undefined,
): string | undefined {
  return slippagePct !== undefined && slippagePct > MAX_SLIPPAGE_PCT && onMainnet(chainKey)
    ? `${String(slippagePct)} % slippage: you could get that much less than quoted. Hilo advises at most ${String(MAX_SLIPPAGE_PCT)} % on mainnet.`
    : undefined;
}
