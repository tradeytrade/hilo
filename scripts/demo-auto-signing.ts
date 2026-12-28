// Auto-signing demo (ADR-0028, Part C) on an empty local chain: a rule signs what it covers without
// asking, anything above it asks as usual, and a restart pauses the rule until the password resumes
// it with what it had already spent. Needs no network. Takes a few seconds.
import { startAnvil } from "@hilo/chain/testing";
import type { RunEvent } from "@hilo/engine";
import { GraphSchema, type Graph } from "@hilo/graph";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../apps/runner/src/config";
import { createContext } from "../apps/runner/src/create-context";
import { buildServer } from "../apps/runner/src/http/server";
import type { RuleView } from "../apps/runner/src/policies/rule-service";

const PASSWORD = "demo password, fork only";
const URL = "/api/v1/auto-signing";

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

interface Wallet {
  readonly id: string;
  readonly label: string;
  readonly address: string;
}

const anvil = await startAnvil({ chainId: 31337 });
const dir = mkdtempSync(join(tmpdir(), "hilo-demo-"));
const env = { HILO_DATA_DIR: dir, HILO_FORK_RPC_URL: anvil.rpcUrl };

/** How many dialogs opened. The demo declines each one. */
let asked = 0;
let finished: ((status: string) => void) | undefined;

async function startRunner() {
  const ctx = createContext(loadConfig(env), env);
  const app = await buildServer(ctx);
  const session = ctx.auth.sessions.claim(ctx.auth.sessions.startCode()) ?? "";
  ctx.hub.add({
    send: (data) => {
      const message = JSON.parse(data) as {
        type: string;
        event?: RunEvent;
        request?: { id: string; digest: string; title: string };
      };
      if (message.type === "confirm" && message.request !== undefined) {
        const { id, digest, title } = message.request;
        asked += 1;
        say(`    ? the usual dialog: ${title} (declined)`);
        void ctx.broker.decide(id, { approve: false, digest }).catch(() => undefined);
      }
      if (message.event?.type === "log") {
        say(`    ${message.event.message}`);
      }
      if (message.event?.type === "run:finished") {
        finished?.(message.event.status);
      }
    },
  });
  return {
    call: async <T>(method: "GET" | "POST", url: string, body?: object): Promise<T> => {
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
    },
    close: async (): Promise<void> => {
      await app.close();
      ctx.close();
    },
  };
}

function pay(from: Wallet, to: Wallet, raw: string): Graph {
  const wallet = ({ id, label, address }: Wallet) => ({
    type: "wallet",
    value: { id, label, address },
  });
  const token = { chainId: 31337, address: "native", symbol: "ETH", decimals: 18 };
  return GraphSchema.parse({
    schemaVersion: 1,
    id: "scr_demo_rule",
    name: "Pay Savings",
    settings: { chainDefault: "anvil-base-fork" },
    nodes: [
      { id: "s", type: "trigger.onRun", position: { x: 0, y: 0 } },
      {
        id: "t",
        type: "action.transfer",
        position: { x: 300, y: 0 },
        literals: {
          from: wallet(from).value,
          to: wallet(to).value,
          amount: { raw, decimals: 18, token },
        },
      },
    ],
    edges: [{ id: "e", from: { node: "s", pin: "exec" }, to: { node: "t", pin: "exec" } }],
  });
}

let runner = await startRunner();
try {
  const created = await runner.call<{ words: string[]; status: { backupCheck: number[] } }>(
    "POST",
    "/api/v1/keystore/create",
    { password: PASSWORD },
  );
  await runner.call("POST", "/api/v1/keystore/verify", {
    answers: Object.fromEntries(
      created.status.backupCheck.map((position) => [String(position), created.words[position - 1]]),
    ),
  });
  const wallet = (label: string): Promise<Wallet> =>
    runner.call<Wallet>("POST", "/api/v1/wallets", { label });
  const main = await wallet("Main");
  const savings = await wallet("Savings");
  await runner.call("POST", `/api/v1/wallets/${main.id}/fund-on-fork`);

  /** Runs a transfer and returns how it ended and how many times it asked. */
  const send = async (eth: string, raw: string): Promise<{ status: string; asked: number }> => {
    say(`  Send ${eth} ETH`);
    const before = asked;
    const done = new Promise<string>((resolve) => {
      finished = resolve;
    });
    await runner.call("POST", "/api/v1/runs", {
      graph: pay(main, savings, raw),
      triggerId: "s",
      mode: "fork",
    });
    const status = await done;
    say(`    ■ ${status}`);
    return { status, asked: asked - before };
  };
  const rule = async (): Promise<RuleView | undefined> =>
    (await runner.call<{ rules: RuleView[] }>("GET", URL)).rules[0];

  say("▶ A rule: transfers from Main to your own wallets, at most 0.01 ETH each, 0.05 in 24 h");
  await runner.call("POST", `${URL}/rules`, {
    rule: {
      name: "Small sends",
      vault: "development",
      networks: ["anvil-base-fork"],
      wallets: [main.id],
      actions: ["transfer"],
      anyToken: false,
      caps: [
        { chain: "anvil-base-fork", token: "native", perTx: "0.01", perDay: "0.05", total: "0.2" },
      ],
      recipients: { any: false, ownWallets: true, addresses: [] },
      scripts: "any",
      overrideLimits: false,
      hours: 24,
    },
    password: PASSWORD,
  });
  const covered = await send("0.005", "5000000000000000");
  const above = await send("0.02", "20000000000000000");

  say("▶ The runner restarts: the rule is paused, so even 0.005 asks");
  const spent = (await rule())?.caps[0]?.spentTotal;
  await runner.close();
  runner = await startRunner();
  await runner.call("POST", "/api/v1/keystore/unlock", { password: PASSWORD });
  const paused = await send("0.005", "5000000000000000");

  say("▶ Resumed with the password: same expiry, and what it spent still counts");
  const id = (await rule())?.id ?? "";
  await runner.call("POST", `${URL}/resume`, {
    vault: "development",
    rules: [id],
    schedules: [],
    password: PASSWORD,
  });
  const kept = (await rule())?.caps[0]?.spentTotal === spent;
  const resumed = await send("0.005", "5000000000000000");

  const signed = [covered, resumed].every((run) => run.status === "succeeded" && run.asked === 0);
  const askedFor = [above, paused].every((run) => run.status !== "succeeded" && run.asked === 1);
  const ok = signed && askedFor && kept;
  say(ok ? "✓ Only what the rule covers was signed without asking." : "✗ Unexpected result.");
  process.exitCode = ok ? 0 : 1;
} finally {
  await runner.close();
  await anvil.stop();
  rmSync(dir, { recursive: true, force: true });
}
