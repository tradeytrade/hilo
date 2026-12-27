import type { ChildProcess } from "node:child_process";

/** Polls `check` until it returns true. Fails early if `child` exits, or after `timeoutMs`. */
export async function waitUntil(
  label: string,
  check: () => Promise<boolean>,
  child: ChildProcess,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`${label} stopped before it was ready (see its output above).`);
    }
    if (await check().catch(() => false)) {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(`${label} was not ready after ${String(timeoutMs / 1000)} s.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

async function post(url: string, method: string): Promise<unknown> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }),
    signal: AbortSignal.timeout(2_000),
  });
  return response.ok ? ((await response.json()) as { result?: unknown }).result : undefined;
}

/** An EVM JSON-RPC endpoint that answers `eth_chainId`. */
export async function evmReady(url: string): Promise<boolean> {
  return (await post(url, "eth_chainId")) !== undefined;
}

/** A Solana JSON-RPC endpoint whose `getHealth` is "ok". */
export async function solanaReady(url: string): Promise<boolean> {
  return (await post(url, "getHealth")) === "ok";
}

/** An HTTP endpoint that answers 200. */
export async function httpReady(url: string): Promise<boolean> {
  const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
  return response.ok;
}
