import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The E2E runner's port; `pnpm dev` uses 4317. */
export const RUNNER_PORT = 4327;
export const RUNNER = `http://127.0.0.1:${String(RUNNER_PORT)}`;
/** A second runner, whose test turns mainnet on. Its RPC settings lead nowhere: it can reach no real chain. */
export const MAINNET_RUNNER_PORT = 4328;
/** The password of the throwaway vault `vault.spec.ts` creates in the E2E data folder. */
export const VAULT_PASSWORD = "e2e vault password 2026";
const VARIABLE = "HILO_E2E_DATA_DIR";
const PREFIX = "hilo-e2e-";

/**
 * The E2E runner's own data folder: never the real one, and new for every run (mkdtemp, so no
 * other user can prepare it). Made once by Playwright's main process; workers inherit the variable.
 */
export function e2eDataDir(): string {
  const existing = process.env[VARIABLE];
  if (existing !== undefined && existing !== "") {
    return existing;
  }
  // Earlier runs' folders: on Windows the runner still holds them open at teardown.
  for (const name of readdirSync(tmpdir()).filter((entry) => entry.startsWith(PREFIX))) {
    try {
      rmSync(join(tmpdir(), name), { recursive: true, force: true });
    } catch {
      // Still in use, or another user's: leave it.
    }
  }
  const created = mkdtempSync(join(tmpdir(), PREFIX));
  process.env[VARIABLE] = created;
  return created;
}

/** Where the E2E runner writes its current one-time link (HILO_LINK_FILE, ADR-0018). */
export function linkFile(): string {
  return join(e2eDataDir(), "open-link.txt");
}

/** The second runner's folder: a vault of its own, inside the run's folder. */
export function mainnetDataDir(): string {
  const dir = join(e2eDataDir(), "mainnet");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** The one-time link of the second runner. Its one test opens one page, so no invites. */
export function mainnetLink(): string {
  const code = /#code=([0-9a-f]{64})/.exec(
    readFileSync(join(mainnetDataDir(), "open-link.txt"), "utf8"),
  )?.[1];
  return `/#code=${code ?? ""}`;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One session for the test process tree, claimed with the code the runner printed. Workers run in
 * parallel and a code works once, so the first claim happens under a lock (an atomic mkdir) and
 * its session is shared through a file in the run's own data folder.
 */
export async function testSession(): Promise<string> {
  const dir = e2eDataDir();
  const stored = join(dir, "e2e.session");
  const lock = join(dir, "e2e.lock");
  for (let tries = 0; tries < 300; tries += 1) {
    if (existsSync(stored)) {
      return readFileSync(stored, "utf8");
    }
    try {
      mkdirSync(lock);
    } catch {
      await sleep(100);
      continue;
    }
    try {
      const code = /#code=([0-9a-f]{64})/.exec(readFileSync(linkFile(), "utf8"))?.[1] ?? "";
      const response = await fetch(`${RUNNER}/api/v1/session/claim`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      const { session } = (await response.json()) as { session: string };
      writeFileSync(stored, session);
      return session;
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  }
  throw new Error("No E2E runner session after 30 s.");
}

/** A fresh one-time link for one page, as "open another tab" gives it. */
export async function freshLink(): Promise<string> {
  const response = await fetch(`${RUNNER}/api/v1/session/invite`, {
    method: "POST",
    headers: { authorization: `Bearer ${await testSession()}` },
  });
  const { code } = (await response.json()) as { code: string };
  return `/#code=${code}`;
}
