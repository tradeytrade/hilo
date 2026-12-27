import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

/**
 * Settings the integration tests may take from `.env`. Only these: `.env` also holds things tests
 * must never pick up (a Telegram token, HILO_ENABLE_MAINNET).
 */
export const TEST_ENV_NAMES = ["SOLANA_MAINNET_RPC_URL"] as const;

/**
 * Copies the named settings from a `.env` text into `env`, unless `env` already has a value: what
 * the shell or CI sets wins. Returns the names it set, never their values.
 */
export function applyTestEnv(
  text: string,
  env: Record<string, string | undefined>,
  names: readonly string[] = TEST_ENV_NAMES,
): string[] {
  const file = parseEnv(text);
  const set: string[] = [];
  for (const name of names) {
    const value = file[name]?.trim();
    if (value !== undefined && value !== "" && (env[name] ?? "") === "") {
      env[name] = value;
      set.push(name);
    }
  }
  return set;
}

/** `applyTestEnv` from the repository's `.env`, if there is one (never in CI). */
export function loadTestEnv(path: string | URL, env: Record<string, string | undefined>): string[] {
  return existsSync(path) ? applyTestEnv(readFileSync(path, "utf8"), env) : [];
}
