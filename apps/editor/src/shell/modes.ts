import type { ExecutionMode } from "@hilo/engine";
import { findChain, requireNetwork, versionOf, type NetworkKey } from "@hilo/graph";
import type { RunnerChain } from "../runner/types";

export interface ModeInfo {
  readonly label: string;
  /** Tailwind classes for the mode's color dot and active text. */
  readonly dot: string;
  readonly text: string;
}

export const MODE_INFO: Record<ExecutionMode, ModeInfo> = {
  simulation: {
    label: "Simulation",
    dot: "bg-mode-simulation",
    text: "text-mode-simulation",
  },
  fork: {
    label: "Fork",
    dot: "bg-mode-fork",
    text: "text-mode-fork",
  },
  testnet: {
    label: "Testnet",
    dot: "bg-mode-testnet",
    text: "text-mode-testnet",
  },
  mainnet: {
    label: "Mainnet",
    dot: "bg-mode-mainnet",
    text: "text-mode-mainnet",
  },
};

/**
 * A network as a mode sees it: "Arbitrum fork" in Fork, "Arbitrum Sepolia" in Testnet, "Arbitrum
 * mainnet" in Mainnet.
 */
export function placeName(mode: ExecutionMode, network: NetworkKey): string {
  const { name } = requireNetwork(network);
  if (mode === "mainnet") {
    return `${name} mainnet`;
  }
  const chain = mode === "simulation" ? undefined : versionOf(network, mode);
  return (chain === undefined ? undefined : findChain(chain)?.name) ?? name;
}

/**
 * What keeps scripts on this network from running in this mode, or undefined. `chains` are the runner's: on
 * mainnet they say which setting in .env a network still needs.
 */
export function networkProblem(
  mode: ExecutionMode,
  network: NetworkKey,
  chains: readonly RunnerChain[] = [],
): string | undefined {
  if (mode === "simulation") {
    return undefined;
  }
  const key = versionOf(network, mode);
  if (key === undefined) {
    return `${requireNetwork(network).name} has no ${mode === "fork" ? "local fork" : mode} in Hilo`;
  }
  // Callers go on after the sentence, so its full stop is theirs.
  return chains.find((chain) => chain.key === key)?.needs?.replace(/\.$/, "");
}

/** The same as an answer to Run: a missing setting names itself, anything else needs a choice. */
export function networkAnswer(
  mode: ExecutionMode,
  network: NetworkKey,
  chains: readonly RunnerChain[],
): string | undefined {
  const problem = networkProblem(mode, network, chains);
  if (problem === undefined) {
    return undefined;
  }
  return versionOf(network, mode === "simulation" ? "fork" : mode) === undefined
    ? `${problem}. Choose another mode or network.`
    : `${problem}.`;
}
