// Milestone 5 demo: on a local fork of Base (chain ID 31337), buy USDC with ETH and sell half of it
// back, through real scripts, the pre-flight pipeline and Uniswap V3. The demo answers each
// confirmation as you would in the editor (printing what it shows), giving the vault password when
// the runner asks for it. Needs network access to fork Base (BASE_RPC_URL, or Base's public RPC).
import { startAnvil } from "@hilo/chain/testing";
import { encodeValue, nativeToken, parseAmount, type TokenRef } from "@hilo/graph";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../apps/runner/src/config";
import { createContext } from "../apps/runner/src/create-context";
import { buildServer } from "../apps/runner/src/http/server";
import type { ConfirmationMessage } from "../apps/runner/src/tx/confirmations";

const PASSWORD = "demo password, fork only";
// An empty value (e.g. `BASE_RPC_URL=` in .env) means the default too.
const upstream =
  process.env.BASE_RPC_URL === undefined || process.env.BASE_RPC_URL === ""
    ? "https://mainnet.base.org"
    : process.env.BASE_RPC_URL;
// Native USDC on Base, from https://developers.circle.com/stablecoins/usdc-contract-addresses.
const USDC: TokenRef = {
  chainId: 31337,
  address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  symbol: "USDC",
  decimals: 6,
};

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

say("▶ Forking Base into a local chain (chain ID 31337)…");
const anvil = await startAnvil({ forkUrl: upstream, chainId: 31337, startupTimeoutMs: 120_000 });
const dir = mkdtempSync(join(tmpdir(), "hilo-demo-"));
const env = { HILO_DATA_DIR: dir, HILO_FORK_RPC_URL: anvil.rpcUrl };
const ctx = createContext(loadConfig(env), env);
const app = await buildServer(ctx);
const session = ctx.auth.sessions.claim(ctx.auth.sessions.startCode()) ?? "";

async function call<T>(method: "GET" | "POST", url: string, body?: object): Promise<T> {
  const response = await app.inject({
    method,
    url,
    headers: { host: "127.0.0.1:4317", authorization: `Bearer ${session}` },
    ...(body === undefined ? {} : { payload: body }),
  });
  if (response.statusCode >= 400) {
    throw new Error(`${method} ${url}: ${response.body}`);
  }
  return response.json<T>();
}

// The "editor": print each confirmation, then approve it (with the password for step-up).
const finished = new Map<string, (status: string, message?: string) => void>();
ctx.hub.add({
  send: (data) => {
    const message = JSON.parse(data) as
      | ConfirmationMessage
      | {
          type: "run";
          event: { type: string; runId: string; status?: string; error?: { message: string } };
        }
      | { type: string };
    if (message.type === "confirm") {
      const { request } = message as Extract<ConfirmationMessage, { type: "confirm" }>;
      say(`  ┌ Confirm: ${request.title}`);
      for (const [label, value] of request.lines) {
        say(`  │ ${label.padEnd(22)} ${value}`);
      }
      say(
        request.stepUp === undefined
          ? "  └ Approved"
          : `  └ ${request.stepUp} Approved with the vault password`,
      );
      void call("POST", `/api/v1/confirmations/${request.id}`, {
        approve: true,
        digest: request.digest,
        password: PASSWORD,
      });
    } else if (message.type === "run") {
      const { event } = message as {
        event: { type: string; runId: string; status?: string; error?: { message: string } };
      };
      if (event.type === "run:finished") {
        finished.get(event.runId)?.(event.status ?? "?", event.error?.message);
      }
    }
  },
});

async function run(name: string, type: string, literals: Record<string, unknown>): Promise<void> {
  const graph = {
    schemaVersion: 1,
    id: `scr_demo_${name}`,
    name,
    settings: { chainDefault: "anvil-base-fork" },
    nodes: [
      { id: "start", type: "trigger.onRun", position: { x: 0, y: 0 } },
      { id: "act", type, position: { x: 200, y: 0 }, config: { slippagePct: 1 }, literals },
    ],
    edges: [{ id: "e1", from: { node: "start", pin: "exec" }, to: { node: "act", pin: "exec" } }],
  };
  say(`▶ ${name}`);
  const { runId } = await call<{ runId: string }>("POST", "/api/v1/runs", {
    graph,
    triggerId: "start",
    mode: "fork",
  });
  const [status, message] = await new Promise<[string, string | undefined]>((resolve) => {
    finished.set(runId, (done, error) => {
      resolve([done, error]);
    });
  });
  say(`■ ${status}${message === undefined ? "" : `: ${message}`}`);
}

try {
  const created = await call<{ words: string[]; status: { backupCheck: number[] } }>(
    "POST",
    "/api/v1/keystore/create",
    { password: PASSWORD },
  );
  await call("POST", "/api/v1/keystore/verify", {
    answers: Object.fromEntries(
      created.status.backupCheck.map((position) => [String(position), created.words[position - 1]]),
    ),
  });
  const main = await call<{ id: string; label: string; address: `0x${string}` }>(
    "POST",
    "/api/v1/wallets",
    {
      label: "Main",
    },
  );
  await call("POST", `/api/v1/wallets/${main.id}/fund-on-fork`);
  say(`  Vault created, backup checked; Main ${main.address} funded with 10 ETH on the fork`);
  const dex = await ctx.chains.dex("anvil-base-fork");
  say(`  Uniswap V3 verified on the fork: router ${dex.router} has code`);

  const wallet = encodeValue({ type: "wallet", value: main }).value;
  await run("Buy USDC with 0.05 ETH", "action.buyToken", {
    wallet,
    token: encodeValue({ type: "token", value: USDC }).value,
    amount: encodeValue({
      type: "amount",
      value: parseAmount("0.05", nativeToken("anvil-base-fork")),
    }).value,
  });
  const usdc = await ctx.chains.balanceOf(main.address, USDC);
  say(`  Main now holds ${(Number(usdc.raw) / 1e6).toFixed(6)} USDC`);
  await run("Sell half of it back", "action.sellToken", {
    wallet,
    amount: encodeValue({
      type: "amount",
      value: { raw: usdc.raw / 2n, decimals: 6, token: USDC },
    }).value,
  });

  const { transactions } = await call<{
    transactions: {
      title: string;
      state: string;
      nonce: number;
      hash: string;
      explorer: string | null;
    }[];
  }>("GET", "/api/v1/transactions");
  say("▶ History (newest first)");
  for (const tx of transactions) {
    say(`  ${tx.state.padEnd(9)} nonce ${String(tx.nonce)}  ${tx.title}  ${tx.hash}`);
  }
  say("  (The fork has no block explorer; testnet transactions link to BaseScan.)");
} finally {
  await app.close();
  ctx.close();
  await anvil.stop();
  rmSync(dir, { recursive: true, force: true });
}
