import {
  V3_DEXES,
  evmForks,
  nativeUsdPrice,
  startFork,
  type AnvilInstance,
  type ForkConfig,
} from "@hilo/chain";
import {
  GraphSchema,
  STABLECOINS,
  encodeValue,
  formatAmount,
  nativeToken,
  parseAmount,
  requireNetwork,
  scaledCoins,
  type EvmTokenRef,
  type NetworkKey,
} from "@hilo/graph";
import { defineChain, erc20Abi, parseEther, type Chain, type PublicClient } from "viem";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  answerConfirmations,
  anvilClients,
  deployTestToken,
  literal,
  oneActionScript,
  walletLiteral,
  watchRuns,
  type Confirmations,
  type ScriptWallet,
} from "../testing/onchain-harness";
import { TokenSafety } from "../safety/token-safety";
import { startTestRunner, TEST_PASSWORD, type TestRunner } from "../testing/runner";

/**
 * The same promises on every EVM network Hilo forks (ADR-0024): the recorded contracts are the real
 * ones, and transfers, swaps, errors, the safety check and scheduled swaps work with that network's
 * coin, exchange and stablecoin. Forks read from `<NETWORK>_RPC_URL`, or the network's public RPC.
 * CI runs one job per network with HILO_FORK_NETWORKS; without it, all of them run.
 */
const only = process.env.HILO_FORK_NETWORKS;
const networks = evmForks().filter(
  ({ fork }) => only === undefined || only === "" || only.split(",").includes(fork.network),
);

it("runs on at least one network", () => {
  expect(networks).not.toEqual([]);
});

describe.each(networks.map((config) => [config.name, config] as const))("%s", (_name, config) => {
  const { key } = config;
  const network = requireNetwork(config.fork.network as NetworkKey);
  const coin = nativeToken(config.chainId);
  const stable = STABLECOINS[key] as EvmTokenRef & { address: `0x${string}` };
  const coins = (amount: number): string => scaledCoins(network, amount);
  const chain: Chain = defineChain({
    id: config.chainId,
    name: config.name,
    nativeCurrency: { name: coin.symbol, symbol: coin.symbol, decimals: 18 },
    rpcUrls: { default: { http: [config.defaultUrl] } },
  });
  let anvil: AnvilInstance;
  let client: PublicClient;
  let runner: TestRunner;
  let confirmations: Confirmations;
  let runs: ReturnType<typeof watchRuns>;
  let main: ScriptWallet;
  let savings: ScriptWallet;

  beforeAll(async () => {
    anvil = await startFork(config satisfies ForkConfig);
    client = anvilClients(anvil.rpcUrl, chain).publicClient;
    runner = await startTestRunner({ [config.envVar]: anvil.rpcUrl }, { pollMs: 100 });
    confirmations = answerConfirmations(runner);
    runs = watchRuns(runner);
    await runner.setUpVault();
    const wallet = async (label: string): Promise<ScriptWallet> =>
      (await runner.call("POST", "/api/v1/wallets", { label })).json<ScriptWallet>();
    main = await wallet("Main");
    savings = await wallet("Savings");
    const funded = await runner.call("POST", `/api/v1/wallets/${main.id}/fund-on-fork`, {
      chain: key,
    });
    expect(funded.json()).toEqual({ balance: `${coins(10)} ${coin.symbol}` });
  }, 240_000);

  afterAll(async () => {
    // Undefined if the fork did not start: report that failure, not a second one here.
    await (runner as TestRunner | undefined)?.close();
    await (anvil as AnvilInstance | undefined)?.stop();
  });

  async function run(
    type: string,
    literals: Record<string, unknown>,
    settings: Record<string, unknown> = {},
  ): Promise<{ status: string; message: string | undefined }> {
    confirmations.asked.length = 0;
    const started = await runner.call("POST", "/api/v1/runs", {
      graph: oneActionScript(`scr_${type}`, type, literals, settings, key),
      triggerId: "start",
      mode: "fork",
    });
    expect(started.statusCode).toBe(200);
    return runs.finished(started.json<{ runId: string }>().runId);
  }

  const held = (): Promise<bigint> =>
    client.readContract({
      address: stable.address,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [main.address],
    });
  const amountOf = (text: string, token: EvmTokenRef): unknown =>
    literal({ type: "amount", value: parseAmount(text, token) });
  const line = (label: string): string | undefined =>
    confirmations.asked.at(-1)?.lines.find(([name]) => name === label)?.[1];
  const ok = { status: "succeeded", message: undefined };

  it("reads what its coin is worth from the recorded feed", async () => {
    // The fork's copy of the feed is as old as the block it was started from.
    const { answer, decimals } = await nativeUsdPrice(runner.ctx.chains, key, Date.now());
    expect(decimals).toBe(8);
    expect(answer).toBeGreaterThan(0n);
  });

  it("finds the recorded exchange and stablecoin", async () => {
    expect(await runner.ctx.chains.dex(key)).toBe(V3_DEXES[key]);
    expect(await runner.ctx.chains.tokenInfo(key, stable.address)).toEqual(stable);
  }, 120_000);

  it("transfers its coin, and shows the fee in it", async () => {
    const before = await client.getBalance({ address: savings.address });
    const sent = await run("action.transfer", {
      from: walletLiteral(main),
      to: walletLiteral(savings),
      amount: amountOf(coins(0.1), coin),
    });
    expect(sent).toEqual(ok);
    expect((await client.getBalance({ address: savings.address })) - before).toBe(
      parseEther(coins(0.1)),
    );
    expect(line("Network")).toBe(config.name);
    expect(line("Network fee (at most)")).toMatch(new RegExp(`^[\\d.]+ ${coin.symbol}$`));
    expect(confirmations.asked[0]?.stepUp).toBeUndefined();
  }, 120_000);

  it("buys its stablecoin on its exchange, and sells half back", async () => {
    const bought = await run(
      "action.buyToken",
      {
        wallet: walletLiteral(main),
        token: literal({ type: "token", value: stable }),
        amount: amountOf(coins(0.02), coin),
      },
      { slippagePct: 2 },
    );
    expect(bought).toEqual(ok);
    expect(line("Route")).toMatch(new RegExp(`^${network.exchange}, [\\d.]+ % pool$`));
    const bag = await held();
    // Any of these coins buys more than one dollar, so the pool is a real one.
    expect(bag).toBeGreaterThan(10n ** BigInt(stable.decimals));

    const before = await client.getBalance({ address: main.address });
    const half = { raw: bag / 2n, decimals: stable.decimals, token: stable };
    const sold = await run(
      "action.sellToken",
      { wallet: walletLiteral(main), amount: encodeValue({ type: "amount", value: half }).value },
      { slippagePct: 2 },
    );
    expect(sold).toEqual(ok);
    expect(confirmations.asked.map(({ title }) => title)).toEqual([
      `Allow ${network.exchange} to spend ${formatAmount(half)}`,
      `Swap ${formatAmount(half)} for ${coin.symbol}`,
    ]);
    expect(await held()).toBe(bag - bag / 2n);
    expect(await client.getBalance({ address: main.address })).toBeGreaterThan(before);
  }, 180_000);

  it("says what is wrong with a token without a pool, or of another network", async () => {
    const lonely = await deployTestToken(anvil.rpcUrl, "plain", "LONELY", 10n ** 27n, chain);
    const buy = (token: EvmTokenRef): ReturnType<typeof run> =>
      run("action.buyToken", {
        wallet: walletLiteral(main),
        token: literal({ type: "token", value: token }),
        amount: amountOf(coins(0.01), coin),
      });
    expect((await buy(lonely)).message).toBe(
      `${network.exchange} has no pool for ${coin.symbol} and LONELY on ${config.name}. Try another pair, or check the token.`,
    );
    const elsewhere = STABLECOINS[key === "anvil-bnb-fork" ? "base" : "bnb"] as EvmTokenRef;
    expect((await buy({ ...elsewhere, chainId: config.chainId })).message).toContain(
      `is not a token on ${config.name}. It is ${elsewhere.symbol} on `,
    );
    expect(confirmations.asked).toEqual([]);
  }, 120_000);

  it("checks its stablecoin's safety: it can be bought and sold", async () => {
    const report = await new TokenSafety(runner.ctx.chains).check(
      stable,
      new AbortController().signal,
    );
    expect(report).toMatchObject({ sellable: true, blocking: [] });
    expect(Math.max(report.buyTaxPct, report.sellTaxPct)).toBeLessThan(1);
  }, 180_000);

  it("swaps on a schedule within its grant, without asking", async () => {
    const graph = GraphSchema.parse({
      schemaVersion: 1,
      id: "scr_scheduled",
      name: "Scheduled buy",
      settings: { chainDefault: key },
      nodes: [
        {
          id: "tick",
          type: "trigger.schedule",
          position: { x: 0, y: 0 },
          config: { cron: "* * * * *", timezone: "UTC" },
        },
        {
          id: "buy",
          type: "action.buyToken",
          position: { x: 200, y: 0 },
          config: { slippagePct: 2 },
          literals: {
            wallet: walletLiteral(main),
            token: literal({ type: "token", value: stable }),
            amount: amountOf(coins(0.01), coin),
          },
        },
      ],
      edges: [{ id: "e", from: { node: "tick", pin: "exec" }, to: { node: "buy", pin: "exec" } }],
    });
    await runner.call("PUT", `/api/v1/scripts/${graph.id}`, graph);
    const created = await runner.call("POST", "/api/v1/schedules", {
      scriptId: graph.id,
      triggerId: "tick",
      grant: {
        walletId: main.id,
        budgets: [{ token: "native", perTx: coins(0.01), total: coins(0.05) }],
        recipients: [],
        ownWallets: true,
        swaps: true,
        hours: 1,
      },
      password: TEST_PASSWORD,
      graph,
    });
    expect(created.statusCode, created.body).toBe(200);
    confirmations.asked.length = 0;
    const before = await held();
    const seen = runs.events.length;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      // Straight to the next minute, instead of waiting for it.
      vi.setSystemTime((Math.floor(Date.now() / 60_000) + 1) * 60_000 + 500);
      runner.ctx.scheduler.tick();
      const started = await vi.waitFor(
        () => {
          const event = runs.events.slice(seen).find(({ type }) => type === "run:started");
          expect(event).toBeDefined();
          return event;
        },
        { timeout: 10_000 },
      );
      expect(await runs.finished(started?.runId ?? "")).toEqual(ok);
    } finally {
      vi.useRealTimers();
    }
    expect(await held()).toBeGreaterThan(before);
    expect(confirmations.asked).toEqual([]);
  }, 180_000);
});
