import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from "fastify";
import { loadConfig } from "../config";
import { createContext, type CreatedContext } from "../create-context";
import { buildServer } from "../http/server";
import type { LimitPreset } from "../tx/mainnet-limits";

export const TEST_PASSWORD = "a long enough password";
export const TEST_MAINNET_PASSWORD = "another very long passphrase";

export interface TestRunner {
  readonly app: FastifyInstance;
  readonly ctx: CreatedContext;
  readonly dir: string;
  /** A session claimed with the startup code, as the editor would. */
  readonly session: string;
  /** Authenticated request with the right host. */
  call: (
    method: InjectOptions["method"],
    url: string,
    body?: unknown,
  ) => Promise<LightMyRequestResponse>;
  /** Creates the vault and passes the backup check. Returns the words. */
  setUpVault: () => Promise<string[]>;
  /** Turns mainnet on, as Settings does. */
  turnOnMainnet: () => Promise<void>;
  /** Turns mainnet on and sets up its vault the same way. */
  setUpMainnetVault: (limits?: LimitPreset) => Promise<string[]>;
  /** Stops the runner. `keep` leaves the data folder, to start another runner on it. */
  close: (options?: { keep?: boolean }) => Promise<void>;
}

/** A runner on a temporary data folder, with cheap scrypt so tests stay fast. */
export async function startTestRunner(
  env: Record<string, string> = {},
  txOptions: Parameters<typeof createContext>[3] = {},
  /** An existing data folder (a "restart"); a new temporary one by default. */
  existing?: string,
  keystoreOptions: Parameters<typeof createContext>[2] = {},
): Promise<TestRunner> {
  const dir = existing ?? mkdtempSync(join(tmpdir(), "hilo-runner-"));
  const config = loadConfig({ HILO_DATA_DIR: dir, HILO_RUNNER_PORT: "4317", ...env });
  const ctx = createContext(
    config,
    env,
    { encrypt: { testingCost: 2 ** 10 }, ...keystoreOptions },
    txOptions,
  );
  const app = await buildServer(ctx);
  const session = ctx.auth.sessions.claim(ctx.auth.sessions.startCode());
  if (session === undefined) {
    throw new Error("The test runner refused its own startup code.");
  }
  const call: TestRunner["call"] = (method, url, body) => {
    // The Host must name the port the server really listens on, if it listens at all.
    const address = app.server.address();
    const port = address !== null && typeof address === "object" ? address.port : 4317;
    const headers = { host: `127.0.0.1:${String(port)}`, authorization: `Bearer ${session}` };
    return body === undefined
      ? app.inject({ method: method ?? "GET", url, headers })
      : app.inject({
          method: method ?? "GET",
          url,
          headers,
          payload: body as Record<string, unknown>,
        });
  };
  const setUp = async (base: string, body: Record<string, string>): Promise<string[]> => {
    const created = (await call("POST", `${base}/create`, body)).json<{
      words: string[];
      status: { backupCheck: number[] };
    }>();
    const answers = Object.fromEntries(
      created.status.backupCheck.map((position) => [String(position), created.words[position - 1]]),
    );
    await call("POST", `${base}/verify`, { answers });
    return created.words;
  };
  const turnOnMainnet = async (): Promise<void> => {
    await call("PUT", "/api/v1/mainnet", { enabled: true });
  };
  return {
    app,
    ctx,
    dir,
    session,
    call,
    turnOnMainnet,
    setUpVault: () => setUp("/api/v1/keystore", { password: TEST_PASSWORD }),
    setUpMainnetVault: async (limits = "careful") => {
      await turnOnMainnet();
      return setUp("/api/v1/keystore/mainnet", { password: TEST_MAINNET_PASSWORD, limits });
    },
    close: async (options) => {
      await app.close();
      ctx.close();
      if (options?.keep !== true) {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
