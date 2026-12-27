/** Shape of `GET /api/v1/health` from the runner. */
export interface RunnerHealth {
  readonly status: "ok";
  readonly version: string;
  readonly mainnetEnabled: boolean;
}

export type RunnerStatus =
  | { readonly state: "checking" }
  | { readonly state: "online"; readonly health: RunnerHealth }
  | { readonly state: "offline"; readonly reason: string };

/** What Vite's proxy answers when nothing listens on the runner's port. */
const GATEWAY_ERRORS: ReadonlySet<number> = new Set([502, 503, 504]);

const UNREACHABLE: RunnerStatus = {
  state: "offline",
  reason:
    "Runner is not reachable. Start Hilo with `pnpm start`, or the runner alone with `pnpm --filter @hilo/runner dev`.",
};

function isRunnerHealth(value: unknown): value is RunnerHealth {
  return (
    typeof value === "object" &&
    value !== null &&
    "status" in value &&
    value.status === "ok" &&
    "version" in value &&
    typeof value.version === "string" &&
    "mainnetEnabled" in value &&
    typeof value.mainnetEnabled === "boolean"
  );
}

/** Asks the local runner whether it is up. Never throws: failures become an `offline` status. */
export async function checkRunnerHealth(
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<RunnerStatus> {
  try {
    const response = await fetchImpl("/api/v1/health", signal === undefined ? {} : { signal });
    if (GATEWAY_ERRORS.has(response.status)) {
      return UNREACHABLE;
    }
    if (!response.ok) {
      return { state: "offline", reason: `Runner answered HTTP ${String(response.status)}.` };
    }
    const body: unknown = await response.json();
    if (!isRunnerHealth(body)) {
      return { state: "offline", reason: "Runner sent an unexpected health response." };
    }
    return { state: "online", health: body };
  } catch {
    return UNREACHABLE;
  }
}
