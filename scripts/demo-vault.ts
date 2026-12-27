// Milestone 4 demo: a runner on a throwaway data folder and an empty local chain. Creates a vault
// (real scrypt cost), passes the backup check, derives two wallets, funds one on the chain and
// prints the balances. The words are never printed, and the folder is deleted at the end.
import { startAnvil } from "@hilo/chain/testing";
import { decodeValue, formatAmount } from "@hilo/graph";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../apps/runner/src/config";
import { createContext } from "../apps/runner/src/create-context";
import { buildServer } from "../apps/runner/src/http/server";

const PASSWORD = "demo password, fork only";

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

const anvil = await startAnvil();
const dir = mkdtempSync(join(tmpdir(), "hilo-demo-"));
const env = { HILO_DATA_DIR: dir, HILO_FORK_RPC_URL: anvil.rpcUrl };
const ctx = createContext(loadConfig(env), env);
const app = await buildServer(ctx);
// The one-time startup code, exchanged for a session as the editor would (ADR-0018).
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

try {
  say(`▶ Runner data in a temporary folder; local chain at ${anvil.rpcUrl}`);
  const started = performance.now();
  const created = await call<{ words: string[]; status: { backupCheck: number[] } }>(
    "POST",
    "/api/v1/keystore/create",
    { password: PASSWORD },
  );
  say(
    `  Vault created in ${String(Math.round(performance.now() - started))} ms (scrypt N=2^17): ${String(created.words.length)} words, shown once (not printed here)`,
  );
  const blocked = await app.inject({
    method: "POST",
    url: "/api/v1/wallets",
    headers: { host: "127.0.0.1:4317", authorization: `Bearer ${session}` },
    payload: { label: "Too early" },
  });
  say(
    `  New wallet before the backup check: ${String(blocked.statusCode)} ${blocked.json<{ error: string }>().error}`,
  );
  const answers = Object.fromEntries(
    created.status.backupCheck.map((position) => [String(position), created.words[position - 1]]),
  );
  await call("POST", "/api/v1/keystore/verify", { answers });
  say(`  Backup check passed (words ${created.status.backupCheck.join(", ")})`);

  for (const label of ["Main", "Savings"]) {
    const wallet = await call<{ address: string; index: number }>("POST", "/api/v1/wallets", {
      label,
    });
    say(`  Wallet ${label}: m/44'/60'/0'/0/${String(wallet.index)} → ${wallet.address}`);
  }
  const { wallets } = await call<{ wallets: { id: string; label: string }[] }>(
    "GET",
    "/api/v1/wallets",
  );
  const main = wallets.find((wallet) => wallet.label === "Main");
  if (main !== undefined) {
    await call("POST", `/api/v1/wallets/${main.id}/fund-on-fork`);
    say("  Main funded with 10 ETH (anvil_setBalance, nothing signed)");
  }
  const { balances } = await call<{ balances: { walletId: string; balance: unknown }[] }>(
    "GET",
    "/api/v1/wallets/balances?chain=anvil-base-fork",
  );
  for (const { walletId, balance } of balances) {
    const decoded = decodeValue("amount", balance);
    const label = wallets.find((wallet) => wallet.id === walletId)?.label ?? walletId;
    if (decoded.ok && decoded.typed.type === "amount") {
      say(`  Balance of ${label}: ${formatAmount(decoded.typed.value)}`);
    }
  }
  await call("POST", "/api/v1/keystore/lock");
  say("■ Vault locked");
} finally {
  await app.close();
  ctx.close();
  await anvil.stop();
  rmSync(dir, { recursive: true, force: true });
}
