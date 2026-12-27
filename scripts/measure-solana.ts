/**
 * Measures where time goes on Solana: raw RPC latency and rate limits per endpoint, Jupiter's
 * price paths, and what Hilo's own reads cost (requests and seconds per wallet-panel refresh and
 * per price). Read only: no transaction is built for a wallet, signed or sent.
 *
 *   pnpm measure:solana                 everything
 *   pnpm measure:solana rpc|jupiter|hilo|fork  one part
 *
 * Endpoints are named by their setting, never by URL: a provider URL holds its API key.
 */
import { JupiterClient, SolanaClients, USDC_MINT } from "@hilo/chain";
import { startSurfpool } from "@hilo/chain/testing";
import { SolanaPrices } from "../apps/runner/src/prices/solana-prices";
import { nativeToken, type SolanaAddress, type SolanaTokenRef } from "@hilo/graph";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}
const env = process.env;
function say(line: string): void {
  process.stdout.write(`${line}\n`);
}
const set = (name: string): string | undefined => {
  const value = env[name]?.trim();
  return value === undefined || value === "" ? undefined : value;
};

/** Wallets of Hilo's own database (addresses only), or a public sample address (the Solana cookbook's). */
function solanaAddresses(): SolanaAddress[] {
  const fallback = ["5vftMkHL72JaJG6ExQfGAsT2uGVHpRR7oTNUPMs68Y2N" as SolanaAddress];
  const file = process.env.HILO_DB ?? `${process.env.LOCALAPPDATA ?? ""}/Hilo/hilo.db`;
  if (!existsSync(file)) {
    return fallback;
  }
  // The driver is the runner's dependency.
  interface Db {
    prepare: (sql: string) => { all: () => unknown[] };
    close: () => void;
  }
  const Database = createRequire(new URL("../apps/runner/package.json", import.meta.url))(
    "better-sqlite3",
  ) as new (file: string, options: { readonly: boolean; fileMustExist: boolean }) => Db;
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const rows = db
      .prepare("SELECT address FROM wallets WHERE family = 'solana' AND archived_at IS NULL")
      .all() as { address: string }[];
    return rows.length === 0 ? fallback : rows.map(({ address }) => address as SolanaAddress);
  } finally {
    db.close();
  }
}

// --- Counting every request Hilo makes, by host kind and JSON-RPC method ------------------------

interface Counted {
  requests: number;
  limited: number;
  methods: Map<string, number>;
}
const counted: Counted = { requests: 0, limited: 0, methods: new Map() };
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  counted.requests += 1;
  const body = typeof init?.body === "string" ? init.body : "";
  const url = input instanceof Request ? input.url : String(input);
  let method = new URL(url).hostname.includes("jup.ag") ? `jupiter ${new URL(url).pathname}` : "?";
  try {
    const parsed = JSON.parse(body) as { method?: string } | { method?: string }[];
    method = Array.isArray(parsed) ? `batch(${String(parsed.length)})` : (parsed.method ?? method);
  } catch {
    // Not JSON-RPC.
  }
  counted.methods.set(method, (counted.methods.get(method) ?? 0) + 1);
  const response = await realFetch(input, init);
  if (response.status === 429) {
    counted.limited += 1;
  }
  return response;
};
function resetCount(): void {
  counted.requests = 0;
  counted.limited = 0;
  counted.methods.clear();
}
function countLine(): string {
  const methods = [...counted.methods]
    .sort((a, b) => b[1] - a[1])
    .map(([name, n]) => `${name}×${String(n)}`)
    .join(", ");
  return `${String(counted.requests)} requests (${String(counted.limited)} × 429): ${methods}`;
}

const ms = (from: number): number => Math.round(performance.now() - from);
const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

// --- Raw endpoints ---------------------------------------------------------------------------

interface Endpoint {
  readonly name: string;
  readonly url: string;
}

async function rpcCall(url: string, method: string, params: unknown[]): Promise<number> {
  const response = await realFetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(20_000),
  });
  await response.text();
  return response.status;
}

async function measureEndpoint({ name, url }: Endpoint, owner: SolanaAddress): Promise<void> {
  const tries = 5;
  const latency = async (method: string, params: unknown[]): Promise<string> => {
    const times: number[] = [];
    let failed = 0;
    for (let i = 0; i < tries; i += 1) {
      const start = performance.now();
      const status = await rpcCall(url, method, params).catch(() => 0);
      times.push(ms(start));
      failed += status === 200 ? 0 : 1;
    }
    return `${method} ${String(median(times))} ms${failed > 0 ? ` (${String(failed)}/${String(tries)} failed)` : ""}`;
  };
  say(`\n${name}`);
  say(`  ${await latency("getBalance", [owner])}`);
  say(
    `  ${await latency("getTokenAccountsByOwner", [
      owner,
      { programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" },
      { encoding: "jsonParsed" },
    ])}`,
  );
  say(
    `  ${await latency("getMultipleAccounts", [Array.from({ length: 20 }, () => owner), { encoding: "base64" }])}`,
  );
  // A burst, as a panel refresh with many wallets and tokens would send.
  for (const size of [20, 60]) {
    const start = performance.now();
    const statuses = await Promise.all(
      Array.from({ length: size }, () => rpcCall(url, "getBalance", [owner]).catch(() => 0)),
    );
    const limited = statuses.filter((status) => status === 429).length;
    const failed = statuses.filter((status) => status !== 200 && status !== 429).length;
    say(
      `  burst of ${String(size)} at once: ${String(ms(start))} ms, ${String(limited)} × 429, ${String(failed)} other failures`,
    );
  }
}

async function measureRpc(owner: SolanaAddress): Promise<void> {
  say("== RPC endpoints (median of 5; bursts of concurrent getBalance) ==");
  const endpoints: Endpoint[] = [
    { name: "Devnet, public (api.devnet.solana.com)", url: "https://api.devnet.solana.com" },
    {
      name: "Mainnet, public (api.mainnet-beta.solana.com)",
      url: "https://api.mainnet-beta.solana.com",
    },
  ];
  const devnet = set("SOLANA_DEVNET_RPC_URL");
  if (devnet !== undefined) {
    endpoints.push({ name: "Devnet, your SOLANA_DEVNET_RPC_URL", url: devnet });
  }
  const mainnet = set("SOLANA_MAINNET_RPC_URL");
  if (mainnet !== undefined && !mainnet.includes("api.mainnet-beta.solana.com")) {
    endpoints.push({ name: "Mainnet, your SOLANA_MAINNET_RPC_URL", url: mainnet });
  }
  for (const endpoint of endpoints) {
    await measureEndpoint(endpoint, owner);
    // Let the windows of the rate limits pass before the next one.
    await new Promise((resolve) => setTimeout(resolve, 11_000));
  }
}

// --- Jupiter ---------------------------------------------------------------------------------

const SOL_MINT = "So11111111111111111111111111111111111111112";
const JUPITER_PATHS = {
  "build (what Hilo used for prices)": `https://api.jup.ag/swap/v2/build?inputMint=${SOL_MINT}&outputMint=${USDC_MINT}&amount=1000000000&slippageBps=50&taker=11111111111111111111111111111111&dexes=Whirlpool,Raydium%20CLMM,Meteora%20DLMM,Raydium&dynamicSwap=false&maxBytes=1150`,
  "order without taker (quote only)": `https://api.jup.ag/swap/v2/order?inputMint=${SOL_MINT}&outputMint=${USDC_MINT}&amount=1000000000`,
  "price v3": `https://api.jup.ag/price/v3?ids=${SOL_MINT},${USDC_MINT}`,
} as const;

async function measureJupiter(): Promise<void> {
  say(
    "\n== Jupiter (5 requests back to back per path; 65 s apart, so each starts with a fresh window) ==",
  );
  const key = set("JUPITER_API_KEY");
  for (const [label, keyed] of [
    ["keyless", undefined],
    ["your JUPITER_API_KEY", key],
  ] as const) {
    if (label !== "keyless" && keyed === undefined) {
      say("  (JUPITER_API_KEY is not set: skipped)");
      continue;
    }
    for (const [path, url] of Object.entries(JUPITER_PATHS)) {
      const times: number[] = [];
      const statuses: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        const start = performance.now();
        const status = await realFetch(url, {
          headers: keyed === undefined ? {} : { "x-api-key": keyed },
          signal: AbortSignal.timeout(20_000),
        })
          .then(async (response) => {
            await response.text();
            return response.status;
          })
          .catch(() => 0);
        times.push(ms(start));
        statuses.push(status);
      }
      const ok = statuses.filter((status) => status === 200).length;
      const limited = statuses.filter((status) => status === 429).length;
      say(
        `  ${label}, ${path}: median ${String(median(times))} ms, ${String(ok)}/5 ok, ${String(limited)} × 429${ok + limited < 5 ? `, other: ${statuses.filter((s) => s !== 200 && s !== 429).join(" ")}` : ""}`,
      );
      await new Promise((resolve) => setTimeout(resolve, 65_000));
    }
  }
}

// --- What Hilo does ---------------------------------------------------------------------------

async function measureHilo(owners: SolanaAddress[]): Promise<void> {
  say(`\n== Hilo's own reads on Devnet (${String(owners.length)} wallets) ==`);
  for (const [label, devnetUrl] of [
    ["public Devnet", "https://api.devnet.solana.com"],
    ["your SOLANA_DEVNET_RPC_URL", set("SOLANA_DEVNET_RPC_URL")],
  ] as const) {
    if (devnetUrl === undefined) {
      say(`  ${label}: not set, skipped`);
      continue;
    }
    const clients = new SolanaClients({ SOLANA_DEVNET_RPC_URL: devnetUrl });
    await clients.client("solana-devnet");
    const refresh = async (round: string): Promise<void> => {
      resetCount();
      const start = performance.now();
      const shown = await clients.walletBalances("solana-devnet", owners);
      const failed = shown.filter(({ tokens }) => tokens === undefined).length;
      const tokens = shown.reduce((sum, { tokens: held = [] }) => sum + held.length, 0);
      say(
        `  ${label}, wallet panel ${round}: ${String(ms(start))} ms, ${String(tokens)} tokens, ${String(failed)} wallets failed; ${countLine()}`,
      );
    };
    await refresh("first refresh");
    await refresh("second refresh (within 4 s)");
    // The worst case: something changes ten times in a row and the cache is forgotten each time.
    resetCount();
    const start = performance.now();
    let failed = 0;
    for (let i = 0; i < 10; i += 1) {
      clients.forgetBalances();
      const shown = await clients.walletBalances("solana-devnet", owners);
      failed += shown.filter(({ tokens }) => tokens === undefined).length;
    }
    say(
      `  ${label}, 10 refreshes back to back: ${String(ms(start))} ms, ${String(failed)} wallet reads failed; ${countLine()}`,
    );

    const prices = new SolanaPrices({
      solana: clients,
      jupiter: new JupiterClient(env),
      launch: () => Promise.resolve(undefined),
    });
    // Pyth's USDC feed, quoted as mainnet's mint: only its address and decimals are used.
    const usdc: SolanaTokenRef = {
      family: "solana",
      chain: "solana-devnet",
      address: USDC_MINT,
      symbol: "USDC",
      decimals: 6,
      program: "token",
    };
    for (const round of ["SOL in USDC, first", "SOL in USDC, again (cached)"]) {
      resetCount();
      const begin = performance.now();
      const price = await prices.price(nativeToken("solana-devnet"), usdc);
      say(
        `  ${label}, price ${round}: ${String(ms(begin))} ms, ${price.source}${price.ageSeconds === undefined ? "" : ` (${String(price.ageSeconds)} s old)`}; ${countLine()}`,
      );
    }
  }
}

/**
 * The Solana fork: Surfpool copies each mainnet account on first use, through the public mainnet RPC
 * or SOLANA_MAINNET_RPC_URL. Only reads; the Surfpool started here is stopped at the end.
 */
async function measureFork(owners: SolanaAddress[]): Promise<void> {
  say(`\n== The Solana fork (${String(owners.length)} wallets) ==`);
  for (const [label, upstream] of [
    ["public mainnet upstream", "https://api.mainnet-beta.solana.com"],
    ["your SOLANA_MAINNET_RPC_URL upstream", set("SOLANA_MAINNET_RPC_URL")],
  ] as const) {
    if (upstream === undefined) {
      say(`  ${label}: not set, skipped`);
      continue;
    }
    const surfpool = await startSurfpool({ forkUrl: upstream });
    try {
      const clients = new SolanaClients({ HILO_SOLANA_FORK_RPC_URL: surfpool.rpcUrl });
      let start = performance.now();
      await clients.client("solana-fork");
      say(`  ${label}, checking the fork's programs: ${String(ms(start))} ms`);
      for (const round of ["first refresh", "after a transaction"]) {
        clients.forgetBalances();
        start = performance.now();
        const shown = await clients.walletBalances("solana-fork", owners);
        const failed = shown.filter(({ tokens }) => tokens === undefined).length;
        say(
          `  ${label}, wallet panel ${round}: ${String(ms(start))} ms, ${String(failed)} wallets failed`,
        );
      }
      const prices = new SolanaPrices({
        solana: clients,
        jupiter: new JupiterClient(env),
        launch: () => Promise.resolve(undefined),
      });
      const usdc = (await clients.mintInfo("solana-fork", USDC_MINT)).token;
      start = performance.now();
      const price = await prices.price(nativeToken("solana-fork"), usdc);
      say(
        `  ${label}, price SOL in USDC: ${String(ms(start))} ms, ${price.source}${price.ageSeconds === undefined ? "" : ` (${String(price.ageSeconds)} s old)`}`,
      );
    } finally {
      await surfpool.stop();
    }
  }
}

const part = process.argv[2];
const owners = solanaAddresses();
const [first] = owners;
if (first === undefined) {
  throw new Error("No Solana address to measure with.");
}
say(
  `Settings: SOLANA_DEVNET_RPC_URL ${set("SOLANA_DEVNET_RPC_URL") === undefined ? "not set" : "set"}, SOLANA_MAINNET_RPC_URL ${set("SOLANA_MAINNET_RPC_URL") === undefined ? "not set" : "set"}, JUPITER_API_KEY ${set("JUPITER_API_KEY") === undefined ? "not set" : "set"}.`,
);
if (part === undefined || part === "hilo") {
  await measureHilo(owners);
}
if (part === undefined || part === "fork") {
  await measureFork(owners);
}
if (part === undefined || part === "jupiter") {
  await measureJupiter();
}
if (part === undefined || part === "rpc") {
  await measureRpc(first);
}
