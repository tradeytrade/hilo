import type { NetworkKey } from "@hilo/graph";

/** How much mainnet sends before it asks for the vault password. Chosen with the mainnet vault. */
export const LIMIT_PRESETS = ["careful", "normal", "none"] as const;
export type LimitPreset = (typeof LIMIT_PRESETS)[number];

export function isLimitPreset(value: unknown): value is LimitPreset {
  return LIMIT_PRESETS.some((preset) => preset === value);
}

/** Password above, per transaction, per 24 hours, in thousandths of the coin. */
type Thousandths = readonly [passwordAbove: bigint, perTx: bigint, perDay: bigint];

/**
 * "Careful": about $3, $15 and $70 at the prices of 2026-12-22. They are amounts of the coin on
 * purpose, so no price, wrong or manipulated, can ever raise a limit (ADR-0028 §B4).
 */
const CAREFUL: Readonly<Record<NetworkKey, Thousandths>> = {
  ethereum: [2n, 10n, 50n],
  base: [2n, 10n, 50n],
  arbitrum: [2n, 10n, 50n],
  optimism: [2n, 10n, 50n],
  polygon: [50_000n, 250_000n, 1_250_000n],
  bnb: [6n, 30n, 150n],
  solana: [50n, 250n, 1_250n],
};
/** "Normal" is ten times as much: about $150 a transaction and $700 a day. */
const NORMAL_SCALE = 10n;

/** A preset's limits for a network's coin, in thousandths of it. "none" has no limits at all. */
export function presetLimits(
  preset: Exclude<LimitPreset, "none">,
  network: NetworkKey,
): Thousandths {
  const [passwordAbove, perTx, perDay] = CAREFUL[network];
  // Within Normal's limits a click is enough: it has no smaller amount of its own.
  return preset === "careful"
    ? [passwordAbove, perTx, perDay]
    : [perTx * NORMAL_SCALE, perTx * NORMAL_SCALE, perDay * NORMAL_SCALE];
}
