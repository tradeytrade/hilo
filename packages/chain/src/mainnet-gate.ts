/** Environment variable that unlocks mainnet. Anything other than exactly "true" keeps it off. */
export const MAINNET_ENV_FLAG = "HILO_ENABLE_MAINNET";

/** What to say when something needs mainnet and it is off. */
export const MAINNET_OFF = `Mainnet is off. To use it, set ${MAINNET_ENV_FLAG}=true in .env and restart the runner.`;

/**
 * Mainnet is disabled unless the flag is exactly the string "true". Values such as "1", "yes"
 * or " true " are rejected on purpose: unlocking real funds must be deliberate.
 */
export function isMainnetEnabled(env: Readonly<Record<string, string | undefined>>): boolean {
  return env[MAINNET_ENV_FLAG] === "true";
}
