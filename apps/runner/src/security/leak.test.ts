import { readFileSync, readdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { Writable } from "node:stream";
import { weeklyDca } from "@hilo/nodes";
import WebSocket from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadConfig } from "../config";
import { createContext, type CreatedContext } from "../create-context";
import { loggableError } from "../http/errors";
import { createLogger } from "../http/logging";
import { buildServer, listen } from "../http/server";
import { VAULT_FILES } from "../keystore/keystore";
import { findSecrets, secretsOf, type Secret } from "./secrets";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import type { FastifyInstance } from "fastify";

const PASSWORD = "leak test password 0123";
const MAINNET_PASSWORD = "leak test of the other vault 4567";
/** Stands for an RPC provider's API key inside its URL, as in `.env`. */
const RPC_KEY = "sentinel-rpc-key-9b7e41";
const CHAIN_IDS: Record<string, number> = {
  fork: 31337,
  "base-sepolia": 84532,
  sepolia: 11155111,
  base: 8453,
};

/**
 * An RPC for every network that proves its chain ID and then fails every call, so each error
 * path that could quote the RPC URL (and its key) is taken.
 */
async function failingRpc(): Promise<{ server: Server; url: (network: string) => string }> {
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on("end", () => {
      const network = request.url?.split("/")[1] ?? "";
      const { id, method } = JSON.parse(body) as { id: number; method: string };
      const chainId = CHAIN_IDS[network];
      if (method === "eth_chainId" && chainId !== undefined) {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ jsonrpc: "2.0", id, result: `0x${chainId.toString(16)}` }));
        return;
      }
      response.statusCode = 429;
      response.end("rate limited");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    server,
    url: (network) => `http://127.0.0.1:${String(port)}/${network}/v2/${RPC_KEY}`,
  };
}

/** A WebSocket the runner must refuse: its status and body. */
function refusedSocket(url: string, origin: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const attempt = new WebSocket(url, { headers: { origin } });
    attempt.on("unexpected-response", (_request, response) => {
      let body = "";
      response.on("data", (chunk: Buffer) => (body += chunk.toString()));
      response.on("end", () => {
        resolve({ status: response.statusCode ?? 0, body });
      });
    });
    attempt.on("open", () => {
      attempt.close();
      reject(new Error(`The runner accepted ${url}`));
    });
    attempt.on("error", () => undefined);
  });
}

interface Exchange {
  readonly route: string;
  readonly status: number;
  readonly body: string;
}

/**
 * Drives every endpoint, good and bad requests alike, and then looks for secrets everywhere the
 * runner writes: logs, responses, WebSocket messages and the database.
 */
describe("no key material leaks", () => {
  let dir: string;
  let ctx: CreatedContext;
  let app: FastifyInstance;
  let host: string;
  const logs: string[] = [];
  const exchanges: Exchange[] = [];
  const wsMessages: string[] = [];
  const exercised = new Set<string>();
  /** The two responses that exist to show the words: create and reveal. */
  const allowed: string[] = [];
  let words: string[] = [];
  let mainnetWords: string[] = [];
  let secrets: Secret[] = [];
  let socket: WebSocket;
  let rpc: Server;
  /** Every WebSocket ticket the runner issued. */
  const tickets: string[] = [];
  /** Every one-time code (printed or invited) and every session the runner gave out. */
  const codes: string[] = [];
  const sessions: string[] = [];
  let session = "";
  const claim = async (code: string): Promise<string> => {
    const answer = await call("POST", "/api/v1/session/claim", { body: { code }, auth: false });
    const claimed = (answer.json as { session?: string }).session ?? "";
    if (claimed !== "") {
      sessions.push(claimed);
    }
    return claimed;
  };
  const issueTicket = async (): Promise<string> => {
    const { ticket } = (await call("POST", "/api/v1/ws-ticket")).json as { ticket: string };
    tickets.push(ticket);
    return ticket;
  };

  const call = async (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    options: {
      body?: unknown;
      raw?: string;
      headers?: Record<string, string>;
      auth?: boolean;
    } = {},
  ): Promise<{ status: number; json: unknown }> => {
    const headers: Record<string, string> = {
      host,
      origin: "http://127.0.0.1:5173",
      ...(options.auth === false ? {} : { authorization: `Bearer ${session}` }),
      ...(options.raw === undefined ? {} : { "content-type": "application/json" }),
      ...options.headers,
    };
    const response = await app.inject({
      method,
      url,
      headers,
      ...(options.body === undefined ? {} : { payload: options.body as Record<string, unknown> }),
      ...(options.raw === undefined ? {} : { payload: options.raw }),
    });
    exchanges.push({ route: `${method} ${url}`, status: response.statusCode, body: response.body });
    let json: unknown;
    try {
      json = JSON.parse(response.body);
    } catch {
      json = undefined;
    }
    return { status: response.statusCode, json };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "hilo-leak-"));
    const config = loadConfig({
      HILO_DATA_DIR: dir,
      HILO_RUNNER_PORT: "0",
    });
    const fake = await failingRpc();
    rpc = fake.server;
    ctx = createContext(
      config,
      {
        HILO_FORK_RPC_URL: fake.url("fork"),
        BASE_SEPOLIA_RPC_URL: fake.url("base-sepolia"),
        SEPOLIA_RPC_URL: fake.url("sepolia"),
        BASE_RPC_URL: fake.url("base"),
        // Networks the fake does not know: they fail before anything is read.
        ...Object.fromEntries(
          ["ARBITRUM", "OPTIMISM", "POLYGON", "BNB", "ETHEREUM", "SOLANA_MAINNET"].map((name) => [
            `${name}_RPC_URL`,
            fake.url(name.toLowerCase()),
          ]),
        ),
        BNB_PROTECT_RPC_URL: fake.url("protected"),
      },
      {
        encrypt: { testingCost: 2 ** 10 },
      },
      // Removing a wallet reads every network; here they all answer "nothing".
      {
        reads: {
          evmNative: () => Promise.resolve(0n),
          evmToken: () => Promise.resolve(0n),
          evmDecimals: () => Promise.resolve(18),
          solanaNative: () => Promise.resolve(0n),
          solanaTokenAccounts: () => Promise.resolve([]),
        },
      },
    );
    const sink = new Writable({
      write(chunk: Buffer, _encoding, done) {
        logs.push(chunk.toString());
        done();
      },
    });
    app = await buildServer(ctx, { logger: createLogger(sink, "trace") });
    app.addHook("onResponse", (request, _reply, done) => {
      exercised.add(`${request.method} ${request.routeOptions.url ?? "?"}`);
      done();
    });
    await listen(app, config);
    host = `127.0.0.1:${String((app.server.address() as AddressInfo).port)}`;
    ctx.auth.sessions.onNewCode((code) => codes.push(code));

    // The startup link: claimed once, then dead; wrong codes; an invited tab; a forgotten tab.
    const printed = ctx.auth.sessions.startCode();
    codes.push(printed);
    session = await claim(printed);
    await claim(printed);
    await claim("0".repeat(64));
    const invited = (await call("POST", "/api/v1/session/invite")).json as { code: string };
    codes.push(invited.code);
    const other = await claim(invited.code);
    await call("DELETE", "/api/v1/session", { headers: { authorization: `Bearer ${other}` } });
    await call("GET", "/api/v1/session", { headers: { authorization: `Bearer ${other}` } });

    // Before anything exists, and with every kind of bad request.
    await call("GET", "/api/v1/health", { auth: false });
    await call("GET", "/api/v1/keystore", { auth: false });
    await call("POST", "/api/v1/keystore/unlock", { body: { password: PASSWORD } });
    await call("POST", "/api/v1/keystore/create", { body: { password: "short" } });

    const ticket = await issueTicket();
    socket = new WebSocket(`ws://${host}/api/v1/events?ticket=${ticket}`, {
      headers: { origin: "http://127.0.0.1:5173" },
    });
    socket.on("message", (data: Buffer) => wsMessages.push(data.toString()));
    await new Promise((resolve) => socket.once("open", resolve));
    exercised.add("GET /api/v1/events");
    // Refused sockets: a used ticket, a made-up one, and another website with a fresh one.
    const events = `ws://${host}/api/v1/events?ticket=`;
    for (const [url, origin] of [
      [`${events}${ticket}`, "http://127.0.0.1:5173"],
      [`${events}${"0".repeat(48)}`, "http://127.0.0.1:5173"],
      [`${events}${await issueTicket()}`, "https://evil.example"],
    ] as const) {
      const refused = await refusedSocket(url, origin);
      exchanges.push({ route: "GET /api/v1/events (refused)", ...refused });
    }
    for (const id of [session.split(".")[0], "0".repeat(32)]) {
      await call("POST", "/api/v1/hello", {
        body: { nonce: "0f".repeat(32), session: id },
        auth: false,
      });
    }

    const created = await call("POST", "/api/v1/keystore/create", { body: { password: PASSWORD } });
    allowed.push(exchanges.at(-1)?.body ?? "");
    const { words: shown, status } = created.json as {
      words: string[];
      status: { backupCheck: number[] };
    };
    words = shown;
    // Restore is refused while a vault exists, and for a short list; neither answer may echo.
    await call("POST", "/api/v1/keystore/restore", { body: { words, password: PASSWORD } });
    await call("POST", "/api/v1/keystore/restore", {
      body: { words: words.slice(0, 23), password: PASSWORD },
    });

    // A password inside a malformed body must not be echoed back by the JSON parser.
    await call("POST", "/api/v1/keystore/unlock", { raw: `{"password": "${PASSWORD}"` });
    await call("POST", "/api/v1/keystore/verify", {
      body: { answers: Object.fromEntries(status.backupCheck.map((p) => [String(p), "zoo"])) },
    });
    await call("POST", "/api/v1/keystore/verify", {
      body: {
        answers: Object.fromEntries(status.backupCheck.map((p) => [String(p), words[p - 1]])),
      },
    });
    await call("POST", "/api/v1/keystore/verify", { body: { answers: { "1": words.join(" ") } } });
    const main = (await call("POST", "/api/v1/wallets", { body: { label: "Main" } })).json as {
      id: string;
      address: string;
    };
    await call("POST", "/api/v1/wallets", { body: { label: "Savings" } });
    // A Solana wallet, so its derivation runs too (ADR-0022), and an EVM-only route refusing it.
    const solana = (
      await call("POST", "/api/v1/wallets", { body: { label: "Main (Solana)", family: "solana" } })
    ).json as { id: string };
    await call("POST", `/api/v1/wallets/${solana.id}/fund-on-fork`);
    await call("PATCH", `/api/v1/wallets/${main.id}`, { body: { label: "Spending" } });
    await call("GET", "/api/v1/wallets");
    await call("GET", "/api/v1/chains");
    await call("GET", "/api/v1/chains/running");
    await call("GET", "/api/v1/wallets/balances?chain=anvil-base-fork");
    await call("GET", "/api/v1/wallets/balances?chain=base");
    await call("POST", `/api/v1/wallets/${main.id}/fund-on-fork`);
    // Removing a wallet and bringing it back (ADR-0025); closing accounts refuses an EVM wallet.
    const spare = (await call("POST", "/api/v1/wallets", { body: { label: "Spare" } })).json as {
      id: string;
    };
    await call("GET", `/api/v1/wallets/${spare.id}/removal`);
    await call("POST", `/api/v1/wallets/${spare.id}/removal/check`);
    await call("POST", `/api/v1/wallets/${spare.id}/archive`);
    await call("GET", "/api/v1/wallets");
    await call("POST", `/api/v1/wallets/${spare.id}/restore`);
    await call("POST", `/api/v1/wallets/${solana.id}/close-token-accounts`, {
      body: { chain: "solana-devnet", rentTo: main.id },
    });
    await call("GET", "/api/v1/session");
    await call("POST", "/api/v1/keystore/reveal", { body: { password: "wrong password here" } });
    await call("POST", "/api/v1/keystore/reveal", { body: { password: PASSWORD } });
    allowed.push(exchanges.at(-1)?.body ?? "");
    await call("POST", "/api/v1/keystore/lock");
    await call("POST", "/api/v1/keystore/reveal", { body: { password: PASSWORD } });
    // Several at once: one is checked, the others are told the vault is busy.
    await Promise.all(
      [1, 2, 3].map((n) =>
        call("POST", "/api/v1/keystore/unlock", { body: { password: `${PASSWORD}${String(n)}` } }),
      ),
    );
    // Bodies that are not JSON, or too large, both holding the password.
    await call("POST", "/api/v1/keystore/unlock", {
      raw: `password=${PASSWORD}`,
      headers: { "content-type": "text/plain" },
    });
    await call("POST", "/api/v1/keystore/unlock", {
      raw: JSON.stringify({ password: PASSWORD, padding: PASSWORD.repeat(50_000) }),
    });
    await call("POST", "/api/v1/keystore/unlock", { body: { password: `${PASSWORD}x` } });
    await call("POST", "/api/v1/keystore/unlock", { body: { password: PASSWORD } });
    await call("PUT", `/api/v1/scripts/${weeklyDca.id}`, { body: weeklyDca });
    await call("PUT", "/api/v1/scripts/bad", { body: { schemaVersion: 1, name: PASSWORD } });
    await call("GET", "/api/v1/scripts");
    await call("GET", `/api/v1/scripts/${weeklyDca.id}`);
    await call("DELETE", `/api/v1/scripts/${weeklyDca.id}`);
    await call("GET", "/api/v1/runs");
    await call("POST", "/api/v1/runs", {
      body: { graph: weeklyDca, triggerId: "schedule", mode: "testnet" },
    });
    await call("POST", "/api/v1/runs", { body: { graph: {}, triggerId: "x", mode: "fork" } });
    await call("POST", "/api/v1/runs/nope/cancel");
    await call("POST", "/api/v1/runs/nope/resume", {
      body: { graph: weeklyDca, triggerId: "schedule", mode: "testnet" },
    });

    // M5: a step-up confirmation, answered with a wrong and then the right password over HTTP.
    const confirming = ctx.broker.authorize({
      runId: undefined,
      chain: "anvil-base-fork",
      title: "Leak test",
      lines: [["Amount", "2 ETH"]],
      digest: "ab".repeat(32),
      stepUp: "Above your limit per transaction.",
    });
    const [pending] = (
      (await call("GET", "/api/v1/confirmations")).json as { confirmations: { id: string }[] }
    ).confirmations;
    const decide = `/api/v1/confirmations/${pending?.id ?? "none"}`;
    await call("POST", decide, { body: { approve: true, digest: "ab".repeat(32) } });
    await call("POST", decide, {
      body: { approve: true, digest: "ab".repeat(32), password: `${PASSWORD}x` },
    });
    await call("POST", decide, {
      body: { approve: true, digest: "ab".repeat(32), password: PASSWORD },
    });
    await confirming;
    await call("POST", decide, { body: { approve: false } });
    await call("GET", "/api/v1/transactions");
    await call("GET", "/api/v1/transactions?runId=nope");
    await call("GET", "/api/v1/transactions/nope/status");
    await call("POST", "/api/v1/transactions/nope/speed-up");
    await call("POST", "/api/v1/transactions/nope/cancel");
    await call("GET", "/api/v1/approvals");
    await call("GET", "/api/v1/approvals?chain=anvil-base-fork");

    // M6: the kill switch, reset with a wrong and then the right password.
    await call("GET", "/api/v1/kill-switch");
    await call("POST", "/api/v1/kill-switch", { body: { reason: "leak test" } });
    await call("POST", "/api/v1/kill-switch/reset", { body: { password: `${PASSWORD}x` } });
    await call("POST", "/api/v1/kill-switch/reset", { body: { password: PASSWORD } });
    await call("GET", "/api/v1/notify");
    await call("POST", "/api/v1/notify/test");
    await call("POST", "/api/v1/metadata/images", { body: { data: "bm90IGFuIGltYWdl" } });
    await call("GET", "/meta/hilo.db");
    const grant = {
      walletId: main.id,
      budgets: [{ token: "native", perTx: "0.01", total: "0.02" }],
      recipients: [],
      ownWallets: true,
      swaps: false,
      hours: 24,
    };
    await call("GET", "/api/v1/schedules");
    await call("POST", "/api/v1/schedules", {
      body: { scriptId: "nope", triggerId: "t", grant, password: PASSWORD, graph: {} },
    });
    const weekly = {
      schemaVersion: 1,
      id: "scr_leak_weekly",
      name: "Weekly",
      settings: { chainDefault: "anvil-base-fork" },
      nodes: [
        {
          id: "t",
          type: "trigger.schedule",
          position: { x: 0, y: 0 },
          config: { cron: "0 9 * * 1", timezone: "UTC" },
        },
      ],
      edges: [],
    };
    await call("PUT", "/api/v1/scripts/scr_leak_weekly", { body: weekly });
    const scheduled = { scriptId: "scr_leak_weekly", triggerId: "t", grant, graph: weekly };
    await call("POST", "/api/v1/schedules", {
      body: { ...scheduled, password: `${PASSWORD}x` },
    });
    const schedule = await call("POST", "/api/v1/schedules", {
      body: { ...scheduled, password: PASSWORD },
    });
    const scheduleId = (schedule.json as { id: string }).id;
    await call("POST", `/api/v1/schedules/${scheduleId}/pause`);
    await call("POST", `/api/v1/schedules/${scheduleId}/renew`, {
      body: { password: `${PASSWORD}x`, graph: weekly },
    });
    await call("POST", `/api/v1/schedules/${scheduleId}/renew`, {
      body: { password: PASSWORD, graph: weekly },
    });
    await call("POST", `/api/v1/schedules/${scheduleId}/pause`);
    for (const password of [`${PASSWORD}x`, PASSWORD]) {
      await call("POST", "/api/v1/auto-signing/resume", {
        body: { vault: "development", schedules: [scheduleId], password },
      });
    }
    await call("DELETE", `/api/v1/schedules/${scheduleId}`);
    // The owner's rules: made, changed, renewed and resumed, with the wrong password first.
    const rule = {
      name: "Pay myself",
      vault: "development",
      networks: ["anvil-base-fork"],
      wallets: [main.id],
      actions: ["transfer"],
      anyToken: false,
      caps: [
        { chain: "anvil-base-fork", token: "native", perTx: "0.01", perDay: "0.02", total: "0.03" },
      ],
      recipients: { any: false, ownWallets: true, addresses: [] },
      scripts: "any",
      overrideLimits: false,
      hours: 24,
    };
    const rules = "/api/v1/auto-signing/rules";
    await call("POST", rules, { body: { rule, password: `${PASSWORD}x` } });
    const saved = await call("POST", rules, { body: { rule, password: PASSWORD } });
    const ruleId = (saved.json as { id: string }).id;
    for (const password of [`${PASSWORD}x`, PASSWORD]) {
      await call("PUT", `${rules}/${ruleId}`, { body: { rule, password } });
      await call("POST", `${rules}/${ruleId}/renew`, { body: { hours: 24, password } });
      await call("POST", "/api/v1/auto-signing/everything", {
        body: { vault: "development", overrideLimits: false, hours: 24, password },
      });
    }
    await call("GET", "/api/v1/auto-signing");
    await call("POST", `${rules}/${ruleId}/pause`);
    await call("POST", "/api/v1/auto-signing/resume", {
      body: { vault: "development", rules: [ruleId], password: PASSWORD },
    });
    await call("POST", "/api/v1/auto-signing/pause-all");
    await call("DELETE", `${rules}/${ruleId}`);
    await call("DELETE", `${rules}/everything-development`);
    await call("POST", "/api/v1/schedules/nope/pause");
    await call("DELETE", "/api/v1/schedules/nope");
    await call("POST", "/api/v1/approvals/revoke", {
      body: {
        walletId: main.id,
        chain: "anvil-base-fork",
        token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        spender: main.address,
      },
    });
    await call("GET", "/api/v1/limits?chain=anvil-base-fork");
    const limit = { chain: "anvil-base-fork", token: "native", perTx: "2", perDay: "1" };
    await call("PUT", "/api/v1/limits", { body: { ...limit, password: `${PASSWORD}x` } });
    await call("PUT", "/api/v1/limits", { body: { ...limit, password: PASSWORD } });
    await call("PUT", "/api/v1/limits", { body: { ...limit, perDay: "3", password: PASSWORD } });
    const removal = { chain: "anvil-base-fork", token: "native" };
    await call("DELETE", "/api/v1/limits", { body: { ...removal, password: `${PASSWORD}x` } });
    await call("DELETE", "/api/v1/limits", { body: { ...removal, password: PASSWORD } });
    await call("DELETE", "/api/v1/limits", { body: { ...removal, password: PASSWORD } });
    await call("POST", "/api/v1/session/end-others", { body: { password: `${PASSWORD}x` } });
    await call("POST", "/api/v1/session/end-others", { body: { password: PASSWORD } });
    // Track 2: the vault reset, refused for a wrong phrase and a wrong password (it is tested
    // through to the end in vault-reset.test.ts; here the vault must stay for the run below).
    await call("GET", "/api/v1/keystore/reset");
    await call("GET", "/api/v1/keystore/reset/balances");
    await call("POST", "/api/v1/keystore/reset", {
      body: { password: PASSWORD, confirm: PASSWORD },
    });
    await call("POST", "/api/v1/keystore/reset", {
      body: { password: `${PASSWORD}x`, confirm: "reset development vault" },
    });
    // Track 2, part B: the mainnet vault, with words and a password of its own.
    const vault = "/api/v1/keystore/mainnet";
    const other24 = { password: MAINNET_PASSWORD, limits: "normal" };
    await call("GET", vault);
    // No mainnet is reached once it is on: every RPC here is fake.
    await call("PUT", "/api/v1/mainnet", { body: { enabled: true } });
    await call("POST", `${vault}/create`, { body: { ...other24, limits: PASSWORD } });
    await call("POST", `${vault}/create`, { body: { ...other24, password: PASSWORD } });
    const real = await call("POST", `${vault}/create`, { body: other24 });
    allowed.push(exchanges.at(-1)?.body ?? "");
    const made = real.json as { words: string[]; status: { backupCheck: number[] } };
    mainnetWords = made.words;
    await call("POST", `${vault}/restore`, { body: { ...other24, words: mainnetWords } });
    for (const answer of [() => "zoo", (p: number) => mainnetWords[p - 1]]) {
      await call("POST", `${vault}/verify`, {
        body: {
          answers: Object.fromEntries(made.status.backupCheck.map((p) => [String(p), answer(p)])),
        },
      });
    }
    await call("POST", `${vault}/reveal`, { body: { password: PASSWORD } });
    await call("POST", `${vault}/reveal`, { body: { password: MAINNET_PASSWORD } });
    allowed.push(exchanges.at(-1)?.body ?? "");
    await call("POST", "/api/v1/wallets", { body: { label: "Real", vault: "mainnet" } });
    await call("GET", "/api/v1/wallets/balances?chain=base");
    await call("GET", "/api/v1/wallets/balances?chain=solana");
    const cap = { chain: "base", token: "native", perTx: "0.01", perDay: "0.02" };
    await call("PUT", "/api/v1/limits", { body: { ...cap, password: PASSWORD } });
    await call("PUT", "/api/v1/limits", { body: { ...cap, password: MAINNET_PASSWORD } });
    for (const password of [PASSWORD, MAINNET_PASSWORD]) {
      await call("PUT", "/api/v1/limits/preset", { body: { preset: "none", password } });
    }
    await call("POST", "/api/v1/keystore/lock");
    await call("POST", `${vault}/unlock`, { body: { password: PASSWORD } });
    await call("POST", `${vault}/unlock`, { body: { password: MAINNET_PASSWORD } });
    await call("POST", "/api/v1/keystore/unlock", { body: { password: PASSWORD } });
    await call("GET", "/api/v1/session");
    await call("GET", "/api/v1/nope");
    await call("GET", "/api/v1/session", { headers: { host: "evil.example" } });
    await call("GET", "/api/v1/session", { headers: { origin: "https://evil.example" } });
    await call("GET", "/api/v1/session", { auth: false });
    // A run that reads a balance through the failing RPC, so its error travels in run events.
    const finishedRuns = (): number => wsMessages.join().split('"run:finished"').length - 1;
    const finishedBefore = finishedRuns();
    await call("POST", "/api/v1/runs", {
      body: { graph: balanceScript(main), triggerId: "start", mode: "fork" },
    });
    // Let the runs and the WebSocket settle: wait for the balance run to finish (not a fixed
    // delay, which was too short when the machine was busy), then a little longer.
    for (let waited = 0; waited < 15_000 && finishedRuns() === finishedBefore;) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      waited += 100;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    secrets = [
      ...secretsOf(words, PASSWORD),
      ...secretsOf(mainnetWords, MAINNET_PASSWORD).map((secret) => ({
        ...secret,
        name: `mainnet ${secret.name}`,
      })),
      { name: "RPC key", text: RPC_KEY },
      ...codes.map((code, i) => ({ name: `code ${String(i + 1)}`, text: code })),
      ...sessions.flatMap((token, i) => [
        { name: `session ${String(i + 1)}`, text: token },
        { name: `session ${String(i + 1)} secret`, text: token.split(".")[1] ?? token },
      ]),
      ...tickets.map((ticket, i) => ({ name: `ticket ${String(i + 1)}`, text: ticket })),
    ];
  });

  afterAll(async () => {
    socket.close();
    await app.close();
    ctx.close();
    rpc.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A script whose only work is reading a wallet's balance on the fork. */
  function balanceScript(main: { id: string; address: string }): unknown {
    const wallet = { id: main.id, label: "Spending", address: main.address };
    return {
      schemaVersion: 1,
      id: "scr_leak_balance",
      name: "Balance",
      settings: { chainDefault: "anvil-base-fork" },
      nodes: [
        { id: "start", type: "trigger.onRun", position: { x: 0, y: 0 } },
        { id: "b", type: "wallet.getBalance", position: { x: 0, y: 1 }, literals: { wallet } },
        { id: "l", type: "output.log", position: { x: 1, y: 0 } },
      ],
      edges: [
        { id: "e1", from: { node: "start", pin: "exec" }, to: { node: "l", pin: "exec" } },
        { id: "e2", from: { node: "b", pin: "balance" }, to: { node: "l", pin: "message" } },
      ],
    };
  }

  it("exercised every route", () => {
    // printRoutes draws a tree; each level of indentation adds to its parent's path.
    const stack: string[] = [];
    const routes = app
      .printRoutes({ commonPrefix: false })
      .split("\n")
      .flatMap((line) => {
        const match = /^((?:│ {3}| {4})*)[├└]── (\S+) \(([A-Z, ]+)\)/.exec(line);
        if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) {
          return [];
        }
        const depth = match[1].length / 4;
        stack.length = depth;
        stack.push(match[2]);
        const path = stack.join("");
        return match[3]
          .split(", ")
          .filter((method) => method !== "HEAD")
          .map((method) => `${method} ${path}`);
      });
    expect(routes.length).toBeGreaterThan(15);
    expect(routes.filter((route) => !exercised.has(route))).toEqual([]);
  });

  it("took the paths the review asked for", () => {
    const statusOf = (route: string): number[] =>
      exchanges.filter((exchange) => exchange.route === route).map(({ status }) => status);
    expect(statusOf("GET /api/v1/events (refused)")).toEqual([401, 401, 403]);
    // The printed code worked once; a wrong one never; the invited one once.
    expect(statusOf("POST /api/v1/session/claim")).toEqual([200, 401, 401, 200]);
    expect(statusOf("POST /api/v1/hello")).toEqual([200, 401]);
    // A forgotten session is refused at once.
    expect(statusOf("GET /api/v1/session")).toContain(401);
    expect(codes.length).toBeGreaterThanOrEqual(3);
    const unlocks = statusOf("POST /api/v1/keystore/unlock");
    expect(unlocks).toEqual(expect.arrayContaining([429, 413, 415, 401]));
    expect(statusOf("POST /api/v1/keystore/reveal")).toContain(423);
    // Step-up: no password, a wrong one, the right one; then the question is gone.
    const decisions = exchanges
      .filter(({ route }) => route.startsWith("POST /api/v1/confirmations/"))
      .map(({ status }) => status);
    expect(decisions).toEqual([401, 401, 200, 404]);
    // A limit changes only with the password, and never per transaction above per day.
    expect(statusOf("PUT /api/v1/limits")).toEqual([401, 400, 200, 401, 200]);
    // The mainnet vault: no phrase, the other vault's password, then created; each password opens
    // only its own vault.
    expect(statusOf("POST /api/v1/keystore/mainnet/create")).toEqual([400, 409, 200]);
    expect(statusOf("POST /api/v1/keystore/mainnet/reveal")).toEqual([401, 200]);
    expect(statusOf("POST /api/v1/keystore/mainnet/unlock")).toEqual([401, 200]);
    // A schedule (and its grant) needs the password, to be created, renewed and resumed.
    // Without the script the editor shows: 400.
    expect(statusOf("POST /api/v1/schedules")).toEqual([400, 401, 200]);
    const renewals = exchanges.filter(({ route }) =>
      /^POST \/api\/v1\/schedules\/[0-9a-f-]{36}\/renew$/.test(route),
    );
    expect(renewals.map(({ status }) => status)).toEqual([401, 200]);
    expect(statusOf("POST /api/v1/auto-signing/resume")).toEqual([401, 200, 200]);
    // So does anything that lets a rule sign.
    expect(statusOf("POST /api/v1/auto-signing/rules")).toEqual([401, 200]);
    expect(statusOf("POST /api/v1/auto-signing/everything")).toEqual([401, 200]);
    // Removing one too; a second removal finds nothing.
    expect(statusOf("DELETE /api/v1/limits")).toEqual([401, 200, 404]);
    // Ending the other sessions needs the password too.
    expect(statusOf("POST /api/v1/session/end-others")).toEqual([401, 200]);
    // RPC failures reached the editor, worded without the URL.
    expect(wsMessages.join()).toContain("The RPC that Base fork copies from is limiting requests");
    expect(exchanges.map(({ body }) => body).join()).toContain(
      "The RPC that Base fork copies from is limiting requests",
    );
  });

  it("the scenario really produced logs, errors and messages", () => {
    expect(logs.length).toBeGreaterThan(40);
    expect(exchanges.filter((exchange) => exchange.status >= 400).length).toBeGreaterThan(10);
    expect(wsMessages.length).toBeGreaterThan(3);
    expect(words).toHaveLength(24);
    expect(secrets.length).toBeGreaterThan(50);
  });

  it("shows the words only in create and reveal, a ticket, code or session only when issued", () => {
    const leaks = exchanges
      .filter((exchange) => !allowed.includes(exchange.body))
      .flatMap((exchange) =>
        findSecrets(secrets, exchange.body)
          .filter(
            (secret) =>
              !(exchange.route === "POST /api/v1/ws-ticket" && secret.startsWith("ticket ")) &&
              !(exchange.route === "POST /api/v1/session/invite" && secret.startsWith("code ")) &&
              !(exchange.route === "POST /api/v1/session/claim" && secret.startsWith("session ")),
          )
          .map((secret) => `${exchange.route}: ${secret}`),
      );
    expect(leaks).toEqual([]);
    expect(allowed).toHaveLength(4);
    for (const body of allowed) {
      // The words themselves, as a JSON array, and nothing derived from them.
      const found = findSecrets(secrets, body).map((name) => name.replace(/^mainnet /, ""));
      expect(found).toContain("words 1-3 as JSON");
      expect(found.filter((name) => !/^words \d+-\d+ as JSON$/.test(name))).toEqual([]);
    }
  });

  it("logs no secrets, no code, no session, no ticket and no RPC key", () => {
    const text = logs.join("");
    expect(findSecrets(secrets, text)).toEqual([]);
    expect(text).not.toMatch(/ticket=[0-9a-f]/);
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(MAINNET_PASSWORD);
  });

  it("sends no secrets over the WebSocket", () => {
    expect(findSecrets(secrets, wsMessages.join("\n"))).toEqual([]);
  });

  it("keeps no secrets in the database, its WAL, or any file but the encrypted vaults", () => {
    const files = readdirSync(dir).filter((name) => !Object.values(VAULT_FILES).includes(name));
    expect(files).toContain("hilo.db");
    const leaks = files.flatMap((name) =>
      findSecrets(secrets, readFileSync(join(dir, name))).map((secret) => `${name}: ${secret}`),
    );
    expect(leaks).toEqual([]);
    // The vaults hold ciphertext only.
    for (const file of Object.values(VAULT_FILES)) {
      expect(findSecrets(secrets, readFileSync(join(dir, file)))).toEqual([]);
    }
  });

  it("reports crashes without their message", () => {
    const crash = loggableError(new Error(`boom ${words.join(" ")} ${PASSWORD}`));
    expect(findSecrets(secrets, JSON.stringify(crash))).toEqual([]);
    expect(crash).toMatchObject({ type: "Error", status: 500 });
  });
});
