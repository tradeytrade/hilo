import {
  V3_DEXES,
  requireFork,
  startFork,
  type AnvilInstance,
  type V3Deployment,
} from "@hilo/chain";
import { parseAmount, type EvmTokenRef } from "@hilo/graph";
import {
  erc20Abi,
  parseEther,
  parseTransaction,
  parseUnits,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  answerConfirmations,
  anvilClients,
  anvilRpc,
  createPool,
  deployTestToken,
  ETH,
  literal,
  oneActionScript,
  setTrap,
  walletLiteral,
  watchRuns,
  type Confirmations,
  type ScriptWallet,
} from "../testing/onchain-harness";
import { startTestRunner, TEST_PASSWORD, type TestRunner } from "../testing/runner";
import { ViemTxChain, type TxChain } from "./tx-chain";
import { evmTx } from "./tx-store";

// Native USDC on Base, from https://developers.circle.com/stablecoins/usdc-contract-addresses.
// Checked below: the contract on the fork must answer "USDC" before the test uses it.
const USDC_ADDRESS: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDC: EvmTokenRef = {
  chainId: 31337,
  address: USDC_ADDRESS,
  symbol: "USDC",
  decimals: 6,
};

/**
 * Uniswap V3 on a local fork of Base (chain ID 31337), through real scripts: what every network's
 * suite (networks.int.test.ts) does not repeat. Reads from BASE_RPC_URL, or Base's public RPC.
 */
describe("Uniswap V3 swaps on a Base fork", () => {
  let anvil: AnvilInstance;
  let client: PublicClient;
  let runner: TestRunner;
  let confirmations: Confirmations;
  let runs: ReturnType<typeof watchRuns>;
  let main: ScriptWallet;
  let dex: V3Deployment;

  beforeAll(async () => {
    anvil = await startFork(requireFork("base"));
    client = anvilClients(anvil.rpcUrl).publicClient;
    runner = await startTestRunner({ HILO_FORK_RPC_URL: anvil.rpcUrl }, { pollMs: 100 });
    confirmations = answerConfirmations(runner);
    runs = watchRuns(runner);
    await runner.setUpVault();
    main = (await runner.call("POST", "/api/v1/wallets", { label: "Main" })).json<ScriptWallet>();
    await runner.call("POST", `/api/v1/wallets/${main.id}/fund-on-fork`);
    dex = await runner.ctx.chains.dex("anvil-base-fork");
  }, 180_000);

  afterAll(async () => {
    // Undefined if the fork did not start: report that failure, not a second one here.
    await (runner as TestRunner | undefined)?.close();
    await (anvil as AnvilInstance | undefined)?.stop();
  });

  async function run(script: unknown): Promise<{ status: string; message: string | undefined }> {
    const started = await runner.call("POST", "/api/v1/runs", {
      graph: script,
      triggerId: "start",
      mode: "fork",
    });
    expect(started.statusCode).toBe(200);
    return runs.finished(started.json<{ runId: string }>().runId);
  }

  const balanceOf = (token: EvmTokenRef): Promise<bigint> =>
    token.address === "native"
      ? client.getBalance({ address: main.address })
      : client.readContract({
          address: token.address,
          abi: erc20Abi,
          functionName: "balanceOf",
          args: [main.address],
        });

  const allowanceOf = (token: Address, owner: Address = main.address): Promise<bigint> =>
    client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "allowance",
      args: [owner, dex.router],
    });

  const buy = (token: EvmTokenRef, eth: string) =>
    oneActionScript(
      `scr_buy_${token.symbol}`,
      "action.buyToken",
      {
        wallet: walletLiteral(main),
        token: literal({ type: "token", value: token }),
        amount: literal({ type: "amount", value: parseAmount(eth, ETH) }),
      },
      { slippagePct: 2 },
    );

  const sell = (token: EvmTokenRef, raw: bigint) =>
    oneActionScript(
      `scr_sell_${token.symbol}`,
      "action.sellToken",
      {
        wallet: walletLiteral(main),
        amount: literal({ type: "amount", value: { raw, decimals: token.decimals, token } }),
      },
      { slippagePct: 2 },
    );

  it("verified the official Uniswap contracts on the fork at startup", () => {
    expect(dex).toBe(V3_DEXES["anvil-base-fork"]);
  });

  it("buys and sells USDC in the real ETH/USDC pool", async () => {
    const token = await runner.ctx.chains.tokenInfo("anvil-base-fork", USDC.address);
    expect(token.symbol).toBe("USDC");

    const bought = await run(buy(USDC, "0.02"));
    expect(bought).toEqual({ status: "succeeded", message: undefined });
    const usdc = await balanceOf(USDC);
    expect(usdc).toBeGreaterThan(parseUnits("1", 6));
    // Buying with ETH needs no approval: one confirmation, within the ETH limit.
    expect(confirmations.asked.map((ask) => ask.title)).toEqual(["Swap 0.02 ETH for USDC"]);
    expect(confirmations.asked[0]?.lines).toEqual(
      expect.arrayContaining([expect.arrayContaining(["Route"])]),
    );

    const ethBefore = await balanceOf(ETH);
    confirmations.asked.length = 0;
    const sold = await run(sell(USDC, usdc / 2n));
    expect(sold).toEqual({ status: "succeeded", message: undefined });
    expect(await balanceOf(USDC)).toBe(usdc - usdc / 2n);
    expect(await balanceOf(ETH)).toBeGreaterThan(ethBefore);
    // An exact approval, then the swap; USDC has no limit set, so both asked for the password.
    expect(confirmations.asked.map((ask) => ask.title)).toEqual([
      expect.stringMatching(/^Allow Uniswap V3 to spend [\d.]+ USDC$/),
      expect.stringMatching(/^Swap [\d.]+ USDC for ETH$/),
    ]);
    expect(confirmations.asked.every((ask) => ask.stepUp !== undefined)).toBe(true);
    // The exact approval was used up by the swap: nothing is left for the router to take.
    expect(await allowanceOf(USDC.address as Address)).toBe(0n);
  }, 120_000);

  it("sells a batch, and goes on past a token without a pool", async () => {
    const loose = await deployTestToken(anvil.rpcUrl, "plain", "LOOSE");
    expect(await run(buy(USDC, "0.02"))).toEqual({ status: "succeeded", message: undefined });
    const held = await balanceOf(USDC);
    const batch = oneActionScript(
      "scr_batch",
      "action.sellBatch",
      {
        wallet: walletLiteral(main),
        amounts: literal({
          type: "list<amount>",
          value: [
            { raw: 1n, decimals: loose.decimals, token: loose },
            { raw: held / 2n, decimals: 6, token: USDC },
          ],
        }),
      },
      { sell: "amounts", slippagePct: 2 },
    );
    expect(await run(batch)).toEqual({ status: "succeeded", message: undefined });
    expect(await balanceOf(USDC)).toBe(held - held / 2n);
    const done = runs.events.findLast((event) => event.type === "node:success");
    expect(done?.outputs).toMatchObject({ sold: { value: 1 }, failed: { value: 1 } });
    confirmations.asked.length = 0;
  }, 120_000);

  it("warns when a taxed token delivers less than quoted, and cannot sell it", async () => {
    const taxed = await deployTestToken(anvil.rpcUrl, "taxed", "TAX");
    await createPool(anvil.rpcUrl, dex, taxed.address, parseEther("10"), 10_000n);
    const bought = await run(buy(taxed, "0.1"));
    expect(bought.status).toBe("succeeded");
    const held = await balanceOf(taxed);
    // About 1000 TAX quoted for 0.1 ETH; the token kept 10 % of it.
    expect(held).toBeGreaterThan(parseEther("850"));
    expect(held).toBeLessThan(parseEther("910"));
    expect(
      runs.events.some(
        (event) =>
          event.type === "log" && event.message.includes("may take a fee on every transfer"),
      ),
    ).toBe(true);

    // Uniswap V3 refuses fee-on-transfer input: the simulation catches it before the swap is sent.
    const swapsBefore = runner.ctx.pipeline.store
      .list()
      .map(evmTx)
      .filter((tx) => tx.purpose === "swap");
    const sold = await run(sell(taxed, held));
    expect(sold.status).toBe("failed");
    expect(sold.message).toMatch(/^Simulation reverted: .+\. Nothing was sent\.$/);
    const swapsAfter = runner.ctx.pipeline.store
      .list()
      .map(evmTx)
      .filter((tx) => tx.purpose === "swap");
    expect(swapsAfter).toHaveLength(swapsBefore.length);
  }, 120_000);

  it("buys a honeypot, refuses to send the sell that would revert, and revokes the approval", async () => {
    const honey = await deployTestToken(anvil.rpcUrl, "honeypot", "HNY");
    const pool = await createPool(anvil.rpcUrl, dex, honey.address, parseEther("10"), 10_000n);
    await setTrap(anvil.rpcUrl, honey.address, pool);
    expect((await run(buy(honey, "0.05"))).status).toBe("succeeded");
    const held = await balanceOf(honey);
    expect(held).toBeGreaterThan(0n);

    const sold = await run(sell(honey, held));
    expect(sold.status).toBe("failed");
    expect(sold.message).toMatch(/^Simulation reverted: .+\. Nothing was sent\.$/);
    expect(await balanceOf(honey)).toBe(held);
    // The exact approval went through before the swap was refused; Revoke takes it back.
    expect(await allowanceOf(honey.address)).toBe(held);
    const revoke = await runner.call("POST", "/api/v1/approvals/revoke", {
      walletId: main.id,
      chain: "anvil-base-fork",
      token: honey.address,
      spender: dex.router,
    });
    expect(revoke.statusCode).toBe(202);
    await vi.waitFor(
      async () => {
        expect(await allowanceOf(honey.address)).toBe(0n);
      },
      { timeout: 30_000 },
    );
  }, 120_000);

  /**
   * R7 of the M5 review: a swap that crashes mid-transaction and resumes must never buy twice, nor
   * ask for a second approval. The first runner "crashes" inside the broadcast of the swap (a
   * transaction to SwapRouter02): before sending it, after sending it while it waits in the
   * mempool, or after it was mined. A second runner on the same data folder resumes the run.
   */
  describe("a swap that crashes mid-transaction, then resumes", () => {
    const CRASHES = ["before broadcast", "in the mempool", "after inclusion"] as const;
    let crashed: TestRunner | undefined;
    let resumed: TestRunner | undefined;

    afterEach(async () => {
      await crashed?.close();
      await resumed?.close();
      crashed = undefined;
      resumed = undefined;
      await anvilRpc(client, "evm_setAutomine", [true]);
    });

    /** A runner whose swap broadcast "crashes" once `armed.on` is set. */
    async function crashingRunner(
      crash: (typeof CRASHES)[number],
      armed: { on: boolean },
    ): Promise<TestRunner> {
      return startTestRunner(
        { HILO_FORK_RPC_URL: anvil.rpcUrl },
        {
          pollMs: 100,
          chain: (chains) => {
            const real = new ViemTxChain(chains);
            return Object.assign(Object.create(real) as TxChain, {
              broadcast: async (key: string, raw: Hex): Promise<void> => {
                const to = parseTransaction(raw).to?.toLowerCase();
                if (!armed.on || to !== dex.router.toLowerCase()) {
                  await real.broadcast(key, raw);
                  return;
                }
                if (crash === "in the mempool") {
                  await anvilRpc(client, "evm_setAutomine", [false]);
                }
                if (crash !== "before broadcast") {
                  await real.broadcast(key, raw);
                }
                return new Promise<void>(() => undefined);
              },
            });
          },
        },
      );
    }

    for (const kind of ["buy", "sell"] as const) {
      for (const crash of CRASHES) {
        it(`${kind}: crash ${crash} → resumed once, never signed again`, async () => {
          const armed = { on: false };
          const first = await crashingRunner(crash, armed);
          crashed = first;
          answerConfirmations(first);
          const firstRuns = watchRuns(first);
          await first.setUpVault();
          const created = (
            await first.call("POST", "/api/v1/wallets", { label: "Main" })
          ).json<ScriptWallet>();
          const wallet = { ...created };
          await first.call("POST", `/api/v1/wallets/${wallet.id}/fund-on-fork`);
          const runOn = async (script: unknown): Promise<string> => {
            const started = await first.call("POST", "/api/v1/runs", {
              graph: script,
              triggerId: "start",
              mode: "fork",
            });
            return started.json<{ runId: string }>().runId;
          };
          const balance = (token: EvmTokenRef): Promise<bigint> =>
            token.address === "native"
              ? client.getBalance({ address: wallet.address })
              : client.readContract({
                  address: token.address,
                  abi: erc20Abi,
                  functionName: "balanceOf",
                  args: [wallet.address],
                });

          let script: unknown;
          const amountIn = parseUnits("10", 6);
          if (kind === "buy") {
            script = oneActionScript(
              "scr_crash_buy",
              "action.buyToken",
              {
                wallet: walletLiteral(wallet),
                token: literal({ type: "token", value: USDC }),
                amount: literal({ type: "amount", value: parseAmount("0.01", ETH) }),
              },
              { slippagePct: 2 },
            );
          } else {
            // Before the crash is armed: USDC to sell, and an exact approval of the router, so
            // the sell run itself needs none (the case where a resume used to ask again).
            for (const prep of [
              oneActionScript(
                "scr_prep_buy",
                "action.buyToken",
                {
                  wallet: walletLiteral(wallet),
                  token: literal({ type: "token", value: USDC }),
                  amount: literal({ type: "amount", value: parseAmount("0.02", ETH) }),
                },
                { slippagePct: 2 },
              ),
              oneActionScript("scr_prep_approve", "action.approveToken", {
                owner: walletLiteral(wallet),
                spender: literal({ type: "address", value: dex.router }),
                amount: literal({
                  type: "amount",
                  value: { raw: amountIn, decimals: 6, token: USDC },
                }),
              }),
            ]) {
              expect(await firstRuns.finished(await runOn(prep))).toMatchObject({
                status: "succeeded",
              });
            }
            script = oneActionScript(
              "scr_crash_sell",
              "action.sellToken",
              {
                wallet: walletLiteral(wallet),
                amount: literal({
                  type: "amount",
                  value: { raw: amountIn, decimals: 6, token: USDC },
                }),
              },
              { slippagePct: 2 },
            );
          }

          armed.on = true;
          const nonceBefore = await client.getTransactionCount({ address: wallet.address });
          const usdcBefore = await balance(USDC);
          const runId = await runOn(script);
          let signed: Hex | undefined;
          await vi.waitFor(
            () => {
              signed = first.ctx.pipeline.store.list({ runId }).map(evmTx)[0]?.hash;
              expect(signed).toBeDefined();
            },
            { timeout: 30_000 },
          );
          expect(
            firstRuns.events.some(
              (event) => event.type === "run:finished" && event.runId === runId,
            ),
          ).toBe(false);
          await first.close({ keep: true });
          crashed = undefined;

          // A new runner on the same data folder: the vault is locked, the run is unfinished.
          const second = await startTestRunner(
            { HILO_FORK_RPC_URL: anvil.rpcUrl },
            { pollMs: 100 },
            first.dir,
          );
          resumed = second;
          const asked = answerConfirmations(second);
          const secondRuns = watchRuns(second);
          await second.call("POST", "/api/v1/keystore/unlock", { password: TEST_PASSWORD });
          const sign = vi.spyOn(second.ctx.keystore, "signTransaction");
          const resume = await second.call("POST", `/api/v1/runs/${runId}/resume`, {
            graph: script,
            triggerId: "start",
            mode: "fork",
          });
          expect(resume.statusCode).toBe(200);
          if (crash === "in the mempool") {
            // Still waiting in the mempool; it lands now.
            await vi.waitFor(async () => {
              expect(
                await client.getTransactionCount({ address: wallet.address, blockTag: "pending" }),
              ).toBe(nonceBefore + 1);
            });
            await anvilRpc(client, "evm_mine");
          }
          expect(await secondRuns.finished(runId)).toEqual({
            status: "succeeded",
            message: undefined,
          });

          // Nothing new was approved or signed: the same bytes, one swap, one nonce.
          expect(sign).not.toHaveBeenCalled();
          expect(asked.asked).toEqual([]);
          const rows = second.ctx.pipeline.store.list({ runId }).map(evmTx);
          expect(rows.map((row) => [row.purpose, row.state])).toEqual([["swap", "confirmed"]]);
          expect(rows[0]?.hash).toBe(signed);
          expect(await client.getTransactionCount({ address: wallet.address })).toBe(
            nonceBefore + 1,
          );
          const usdcAfter = await balance(USDC);
          if (kind === "buy") {
            expect(usdcAfter).toBeGreaterThan(usdcBefore);
          } else {
            expect(usdcBefore - usdcAfter).toBe(amountIn);
            expect(await allowanceOf(USDC_ADDRESS, wallet.address)).toBe(0n);
          }
        }, 120_000);
      }
    }
  });
});
