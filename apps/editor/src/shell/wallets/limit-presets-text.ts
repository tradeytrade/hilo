import type { LimitPreset } from "../../runner/types";

/**
 * Mainnet's limits in words. The runner keeps them as amounts of each network's coin
 * (`mainnet-limits.ts`), so the dollars are what they were worth on 2026-12-22.
 */
export const PRESETS: Readonly<
  Record<LimitPreset, { readonly label: string; readonly what: string }>
> = {
  careful: {
    label: "Careful",
    what: "One click up to about $3. The password above that, and always for tokens without a limit.",
  },
  normal: {
    label: "Normal",
    what: "One click up to about $150, and $700 a day. The password above that, and always for tokens without a limit.",
  },
  none: {
    label: "No limits",
    what: "One click for any amount and any token. Never asks for the password.",
  },
};

export const PRESET_ORDER: readonly LimitPreset[] = ["careful", "normal", "none"];
