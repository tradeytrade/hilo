import type { ExecutionMode } from "@hilo/engine";
import { DEFAULT_NETWORK, requireNetwork, type NetworkKey } from "@hilo/graph";
import { MODE_INFO, placeName } from "../shell/modes";

export interface RunPlace {
  /** Short tag on every console line and history entry of the run. */
  readonly short: string;
  /** Where the run executes, in full: the console's first line of the run. */
  readonly long: string;
  /** The Run button's label in this mode. */
  readonly action: string;
  /** Tailwind class for the mode's color. */
  readonly text: string;
}

/** "Base · MAINNET": how a mainnet is named on every line, dialog and list. */
export function mainnetTag(network: NetworkKey): string {
  return `${requireNetwork(network).name} · MAINNET`;
}

/**
 * Where a script of this network runs in this mode. The editor shows it on the Run button before,
 * and on every console line and history entry after, so a simulation can never pass for a real run
 * (or the other way round).
 */
export function runPlace(mode: ExecutionMode, network: NetworkKey = DEFAULT_NETWORK.evm): RunPlace {
  const { text } = MODE_INFO[mode];
  const name = placeName(mode, network);
  switch (mode) {
    case "simulation":
      return {
        short: "Simulation",
        long: "Simulation in this browser (play money; nothing is sent to any chain)",
        action: "Simulate",
        text,
      };
    case "fork":
      return {
        short: name,
        long: `Fork run in the runner, on the local ${name}`,
        action: `Run on ${name}`,
        text,
      };
    case "testnet":
      return {
        short: name,
        long: `Testnet run in the runner, on ${name}`,
        action: `Run on ${name}`,
        text,
      };
    case "mainnet":
      return {
        short: mainnetTag(network),
        long: `Mainnet run in the runner, on ${name}, with real money`,
        action: `Run on ${name}`,
        text,
      };
  }
}
