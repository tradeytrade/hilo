import type { RunEvent, RunStatus } from "@hilo/engine";
import type { ChainFamily, Graph, WalletRef } from "@hilo/graph";

export interface WalletView {
  readonly id: string;
  readonly family: ChainFamily;
  readonly label: string;
  readonly address: string;
  /** Formatted balances, native coin first. */
  readonly balances: readonly string[];
}

export interface StartRequest {
  readonly runId: string;
  readonly graph: Graph;
  readonly triggerId: string;
  /** Pause after each block so the run can be followed on the canvas. */
  readonly stepDelayMs: number;
  /** The runner's wallets (public data only), so a script that names them can be simulated. */
  readonly wallets?: readonly WalletRef[];
}

export type ToSimulator = ({ readonly type: "start" } & StartRequest) | { readonly type: "stop" };

export type FromSimulator =
  | { readonly type: "event"; readonly event: RunEvent }
  | {
      readonly type: "finished";
      readonly status: RunStatus;
      readonly wallets: readonly WalletView[];
    };
