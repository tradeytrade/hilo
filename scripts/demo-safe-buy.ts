// Milestone 6 demo: on a local fork of Base, schedule the "Safe Buy with Check" template every
// minute, twice: once for a normal token and once for a honeypot (a token that cannot be sold). The
// runner starts both on its own, with a signing grant approved once with the vault password. The
// honeypot goes through the check's No path and nothing is bought; the normal token is bought.
// Needs network access to fork Base (BASE_RPC_URL, or Base's public RPC). Takes about two minutes.
import { startAnvil } from "@hilo/chain/testing";
import type { RunEvent } from "@hilo/engine";
import type { Graph } from "@hilo/graph";
import { TEMPLATES } from "@hilo/nodes";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../apps/runner/src/config";
import { createContext } from "../apps/runner/src/create-context";
import { buildServer } from "../apps/runner/src/http/server";
import type { ScheduleView } from "../apps/runner/src/schedules/scheduler";
import { createPool, deployTestToken, setTrap } from "../apps/runner/src/testing/onchain-harness";

type Address = `0x${string}`;

const PASSWORD = "demo password, fork only";
// An empty value (e.g. `BASE_RPC_URL=` in .env) means the default too.
const upstream =
  process.env.BASE_RPC_URL === undefined || process.env.BASE_RPC_URL === ""
    ? "https://mainnet.base.org"
    : process.env.BASE_RPC_URL;
const WAIT_MS = 4 * 60 * 1000;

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

async function call<T>(method: "GET" | "POST" | "PUT", url: string, body?: object): Promise<T> {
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

// What the console of the editor would show for the scheduled runs.
const names = new Map<string, string>();
const scriptNames = new Map<string, string>();
const finished = new Map<string, string>();
ctx.hub.add({
  send: (data) => {
    const message = JSON.parse(data) as { type: string; event?: RunEvent };
    const event = message.event;
    if (message.type !== "run" || event === undefined) {
      return;
    }
    if (event.type === "run:started") {
      names.set(event.runId, scriptNames.get(event.scriptId) ?? event.scriptId);
    }
    const name = names.get(event.runId) ?? "?";
    switch (event.type) {
      case "run:started":
        say(`  ⏱ ${name}: started by its schedule`);
        break;
      case "node:start":
        say(`  ⏱ ${name}: ${event.nodeId}`);
        break;
      case "node:success":
        if (event.nodeId === "check") {
          const score = event.outputs.riskScore?.value;
          say(
            `  ⏱ ${name}: safety check → risk score ${JSON.stringify(score)}, ${event.next.join()}`,
          );
        }
        break;
      case "log":
        say(`  ⏱ ${name}: ${event.message}`);
        break;
      case "tx:confirmed":
        say(`  ⏱ ${name}: ✓ confirmed ${event.tx.hash}`);
        break;
      case "node:error":
        say(`  ⏱ ${name}: ✗ ${event.error.message}`);
        break;
      case "run:finished":
        say(`  ⏱ ${name}: ■ ${event.status}`);
        finished.set(name, event.status);
        break;
      default:
        break;
    }
  },
});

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
  const main = await call<{ id: string; label: string; address: Address }>(
    "POST",
    "/api/v1/wallets",
    { label: "Main" },
  );
  await call("POST", `/api/v1/wallets/${main.id}/fund-on-fork`);
  say(`  Vault created; Main ${main.address} funded with 10 ETH on the fork`);

  const dex = await ctx.chains.dex("anvil-base-fork");
  say("▶ Deploying two test tokens, each with a Uniswap V3 pool of 10 ETH");
  const tokens: { name: string; address: Address }[] = [];
  for (const kind of ["plain", "honeypot"] as const) {
    const symbol = kind === "plain" ? "GOOD" : "TRAP";
    const deployed = await deployTestToken(anvil.rpcUrl, kind, symbol);
    const pool = await createPool(anvil.rpcUrl, dex, deployed.address, 10n ** 19n, 10_000n);
    if (kind === "honeypot") {
      // From now on only the pool itself can move TRAP: buying works, selling reverts.
      await setTrap(anvil.rpcUrl, deployed.address, pool);
    }
    say(`  ${symbol} ${deployed.address} (${kind === "plain" ? "normal" : "a honeypot"})`);
    tokens.push({ name: `Safe Buy ${symbol}`, address: deployed.address });
  }

  const template = TEMPLATES.find((candidate) => candidate.id === "safe-buy");
  if (template === undefined) {
    throw new Error("The Safe Buy with Check template is missing.");
  }
  say("▶ Scheduling the template every minute, once per token");
  for (const [index, token] of tokens.entries()) {
    const built = template.build({ main, savings: main }, `scr_demo_safe_buy_${String(index)}`);
    const graph: Graph = {
      ...built,
      name: token.name,
      nodes: built.nodes.map((node) =>
        node.id === "token"
          ? { ...node, config: { address: token.address } }
          : node.id === "hourly"
            ? { ...node, config: { cron: "* * * * *", timezone: "UTC" } }
            : node,
      ),
    };
    scriptNames.set(graph.id, token.name);
    await call("PUT", `/api/v1/scripts/${graph.id}`, graph);
    await call("POST", "/api/v1/schedules", {
      scriptId: graph.id,
      triggerId: "hourly",
      grant: {
        walletId: main.id,
        budgets: [{ token: "native", perTx: "0.001", total: "0.01" }],
        recipients: [],
        ownWallets: true,
        swaps: true,
        hours: 1,
      },
      password: PASSWORD,
      graph,
    });
  }
  ctx.scheduler.start();
  const { schedules } = await call<{ schedules: ScheduleView[] }>("GET", "/api/v1/schedules");
  for (const schedule of schedules) {
    say(
      `  ${schedule.scriptName}: ${schedule.state}, next ${new Date(schedule.next[0] ?? 0).toISOString()}, ` +
        `signs as Main up to 0.001 ETH per transaction, 0.01 in total, for 1 hour`,
    );
  }
  say("▶ Waiting for the runner to start them on its own (the next minute)…");

  const deadline = Date.now() + WAIT_MS;
  while (finished.size < tokens.length && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  for (const id of schedules.map((schedule) => schedule.id)) {
    await call("POST", `/api/v1/schedules/${id}/pause`);
  }

  say("▶ Result");
  for (const token of tokens) {
    const balance = await ctx.chains.balanceOf(main.address, {
      chainId: 31337,
      address: token.address,
      symbol: token.name.slice(-4),
      decimals: 18,
    });
    say(
      `  ${token.name}: run ${finished.get(token.name) ?? "did not finish"}; Main holds ` +
        `${(Number(balance.raw) / 1e18).toFixed(4)} ${token.name.slice(-4)}`,
    );
  }
  const good = tokens[0];
  const trap = tokens[1];
  const held = async (address: Address): Promise<bigint> =>
    (
      await ctx.chains.balanceOf(main.address, {
        chainId: 31337,
        address,
        symbol: "",
        decimals: 18,
      })
    ).raw;
  const ok =
    good !== undefined &&
    trap !== undefined &&
    (await held(good.address)) > 0n &&
    (await held(trap.address)) === 0n;
  say(ok ? "✓ The honeypot was refused and the normal token was bought." : "✗ Unexpected result.");
  process.exitCode = ok ? 0 : 1;
} finally {
  ctx.scheduler.stop();
  await app.close();
  ctx.close();
  await anvil.stop();
  rmSync(dir, { recursive: true, force: true });
}
