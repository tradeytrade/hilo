/**
 * Execution modes, ordered from safest to riskiest. The order is meaningful: a run may only be
 * started in a mode the user has explicitly selected, and mainnet is additionally gated by
 * `HILO_ENABLE_MAINNET` (see docs/ARCHITECTURE.md §4.3).
 */
export const EXECUTION_MODES = ["simulation", "fork", "testnet", "mainnet"] as const;

export type ExecutionMode = (typeof EXECUTION_MODES)[number];

/** 0 for simulation up to 3 for mainnet. */
export function modeRisk(mode: ExecutionMode): number {
  return EXECUTION_MODES.indexOf(mode);
}

/** True when the mode can move real (or realistic forked) funds and must go through pre-flight. */
export function touchesChain(mode: ExecutionMode): boolean {
  return mode !== "simulation";
}

/** True when the mode can spend assets that have real-world value. */
export function spendsRealFunds(mode: ExecutionMode): boolean {
  return mode === "mainnet";
}
