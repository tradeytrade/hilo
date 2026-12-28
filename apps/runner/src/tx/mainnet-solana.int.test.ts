import {
  FORK_VENUES,
  SURFPOOL_BLOCKHASH_PREFIX,
  USDC_MINT,
  type SolanaRpcConfig,
  type isSafeBlockhash,
} from "@hilo/chain";
import { findSurfpool, startSurfpool, type SurfpoolInstance } from "@hilo/chain/testing";
import { nativeToken, parseAmount, type SolanaAddress, type TokenRef } from "@hilo/graph";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  answerConfirmations,
  literal,
  oneActionScript,
  watchRuns,
  type Confirmations,
} from "../testing/onchain-harness";
import {
  TEST_MAINNET_PASSWORD,
  TEST_PASSWORD,
  startTestRunner,
  type TestRunner,
} from "../testing/runner";
import {
  FORK_URL,
  refreshPools,
  solanaWalletLiteral,
  surfnet,
  type SolanaScriptWallet,
} from "../testing/solana-harness";
import type { LimitPreset } from "./mainnet-limits";
import { KitSolanaTxChain, type SolanaTxChain } from "./solana-tx-chain";
import { solanaTx } from "./tx-store";

/**
 * Surfpool gives blockhashes of its own, which Hilo rightly refuses on mainnet. Here they are the
 * only ones accepted, for every network: nothing these tests sign can be valid on a real one.
 */
vi.mock("../../../../packages/chain/src/solana/solana-rpc-config", async (original) => ({
  ...(await original<{ isSafeBlockhash: typeof isSafeBlockhash }>()),
  isSafeBlockhash: (_config: SolanaRpcConfig, blockhash: string) =>
    blockhash.startsWith(SURFPOOL_BLOCKHASH_PREFIX),
}));

/** Raydium CLMM's small pools move within seconds, so a fork's copy disagrees with the quote. */
const STEADY_VENUES = FORK_VENUES.filter((venue) => venue !== "Raydium CLMM");

const SOL = nativeToken("solana");
const ok = { status: "succeeded", message: undefined };

/** Hilo's real mainnet path (chain key `solana`), on a local copy of Solana. Reads mainnet. */
describe.skipIf(findSurfpool() === undefined || FORK_URL === undefined)(
  "Solana mainnet, on a fork",
  () => {
    let surfpool: SurfpoolInstance;
    let runner: TestRunner | undefined;
    let confirmations: Confirmations;
    let runs: ReturnType<typeof watchRuns>;
    let main: SolanaScriptWallet;
    let savings: SolanaScriptWallet;

    beforeAll(async () => {
      surfpool = await startSurfpool({ forkUrl: FORK_URL ?? "" });
      // Mainnet asks Jupiter for every venue; a fork holds the prices of these only.
      const real = globalThis.fetch;
      vi.stubGlobal("fetch", (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (input instanceof URL && input.pathname.endsWith("/build")) {
          input.searchParams.set("dexes", STEADY_VENUES.join(","));
        }
        return real(input, init);
      });
    }, 90_000);

    afterAll(async () => {
      vi.unstubAllGlobals();
      await (surfpool as SurfpoolInstance | undefined)?.stop();
    });

    afterEach(async () => {
      await runner?.close();
      runner = undefined;
    });

    function current(): TestRunner {
      if (runner === undefined) {
        throw new Error("No runner is started.");
      }
      return runner;
    }

    async function start(solanaChain?: SolanaTxChain, dir?: string): Promise<TestRunner> {
      expect(new URL(surfpool.rpcUrl).hostname).toBe("127.0.0.1");
      const started = await startTestRunner(
        { SOLANA_MAINNET_RPC_URL: surfpool.rpcUrl },
        { pollMs: 50, ...(solanaChain === undefined ? {} : { solanaChain }) },
        dir,
      );
      runner = started;
      confirmations = answerConfirmations(started, TEST_MAINNET_PASSWORD);
      runs = watchRuns(started);
      return started;
    }

    async function newWallets(limits: LimitPreset): Promise<void> {
      const { ctx, setUpVault, setUpMainnetVault } = current();
      await setUpVault();
      await setUpMainnetVault(limits);
      const create = (label: string): SolanaScriptWallet => {
        const { id, address } = ctx.wallets.getSolana(
          ctx.wallets.create(label, "solana", "mainnet").id,
        );
        return { id, address, label };
      };
      main = create("Main");
      savings = create("Savings");
      await surfnet(surfpool.rpcUrl, "surfnet_setAccount", [main.address, { lamports: 5e9 }]);
    }

    const script = (
      type: string,
      literals: Record<string, unknown>,
      settings: Record<string, unknown> = {},
    ): unknown => oneActionScript(`scr_${type}`, type, literals, settings, "solana");

    async function begin(graph: unknown): Promise<string> {
      confirmations.asked.length = 0;
      const body = { graph, triggerId: "start", mode: "mainnet" };
      const started = await current().call("POST", "/api/v1/runs", body);
      expect(started.statusCode, started.body).toBe(200);
      return started.json<{ runId: string }>().runId;
    }
    const run = async (graph: unknown): ReturnType<typeof runs.finished> =>
      runs.finished(await begin(graph));
    const transfer = (amount: string, token: TokenRef = SOL): unknown =>
      script("action.transfer", {
        from: solanaWalletLiteral(main),
        to: solanaWalletLiteral(savings),
        amount: literal({ type: "amount", value: parseAmount(amount, token) }),
      });
    const balance = async (owner: SolanaAddress, token: TokenRef = SOL): Promise<bigint> => {
      if (token.family !== "solana") {
        throw new Error("not a Solana token");
      }
      return (await current().ctx.solana.balanceOf(owner, token)).raw;
    };
    const stepUps = (): (string | undefined)[] => confirmations.asked.map(({ stepUp }) => stepUp);

    it("sends SOL with one click, and asks for the mainnet password above the limit", async () => {
      await start();
      await newWallets("careful");
      expect(await run(transfer("0.02"))).toEqual(ok);
      expect(await balance(savings.address)).toBe(20_000_000n);
      expect(stepUps()).toEqual([undefined]);
      expect(current().ctx.pipeline.store.list().map(solanaTx)).toMatchObject([
        { chainKey: "solana", state: "confirmed" },
      ]);

      confirmations.answer = "wait";
      const waiting = begin(transfer("0.2"));
      await vi.waitFor(() => {
        expect(current().ctx.broker.list()).toHaveLength(1);
      }, 60_000);
      const [asked] = current().ctx.broker.list();
      expect(asked?.stepUp).toContain("SOL");
      const decide = (password: string): Promise<void> =>
        current().ctx.broker.decide(asked?.id ?? "", {
          approve: true,
          digest: asked?.digest ?? "",
          password,
        });
      await expect(decide(TEST_PASSWORD)).rejects.toThrow();
      expect(await balance(savings.address)).toBe(20_000_000n);
      await decide(TEST_MAINNET_PASSWORD);
      expect(await runs.finished(await waiting)).toEqual(ok);
      expect(await balance(savings.address)).toBe(220_000_000n);
    }, 180_000);

    it("buys, sells and sends USDC with no password when there are no limits", async () => {
      await start();
      await newWallets("none");
      const usdc = await current().ctx.solana.tokenInfo("solana", USDC_MINT);
      const wallet = solanaWalletLiteral(main);
      const bought = await run(
        script(
          "action.buyToken",
          {
            wallet,
            token: literal({ type: "token", value: usdc }),
            amount: literal({ type: "amount", value: parseAmount("0.5", SOL) }),
          },
          { slippagePct: 3 },
        ),
      );
      expect(bought).toEqual(ok);
      const held = await balance(main.address, usdc);
      expect(held).toBeGreaterThan(1_000_000n);
      const amount = (raw: bigint): unknown =>
        literal({ type: "amount", value: { raw, decimals: usdc.decimals, token: usdc } });
      const sell = script(
        "action.sellToken",
        { wallet, amount: amount(held / 2n) },
        { slippagePct: 3 },
      );
      await refreshPools(surfpool.rpcUrl, current(), main.address);
      expect(await balance(main.address, usdc)).toBe(held);
      expect(await run(sell)).toEqual(ok);
      expect(await balance(main.address, usdc)).toBe(held - held / 2n);
      expect(await run(transfer("1", usdc))).toEqual(ok);
      expect(await balance(savings.address, usdc)).toBe(1_000_000n);
      expect(stepUps()).toEqual([undefined]);
    }, 240_000);

    it("a rule signs what it covers, and nothing else, also after a restart", async () => {
      const first = await start();
      await newWallets("none");
      const usdc = await first.ctx.solana.tokenInfo("solana", USDC_MINT);
      type Caps = readonly { token: string; perTx?: string; perDay?: string; buyOnly?: true }[];
      const save = async (caps: Caps, id?: string): Promise<string> => {
        const url = "/api/v1/auto-signing/rules";
        const answer = await first.call(
          id === undefined ? "POST" : "PUT",
          id === undefined ? url : `${url}/${id}`,
          {
            password: TEST_MAINNET_PASSWORD,
            rule: {
              name: "Small ones",
              vault: "mainnet",
              networks: ["solana"],
              wallets: [main.id],
              actions: ["transfer", "swap"],
              anyToken: false,
              caps: caps.map((cap) => ({ chain: "solana", ...cap })),
              recipients: { any: false, ownWallets: true, addresses: [] },
              scripts: "any",
              overrideLimits: false,
              hours: 24,
            },
          },
        );
        expect(answer.statusCode, answer.body).toBe(200);
        return answer.json<{ id: string }>().id;
      };
      const native = { token: "native", perTx: "0.1", perDay: "1" };
      const buy = script(
        "action.buyToken",
        {
          wallet: solanaWalletLiteral(main),
          token: literal({ type: "token", value: usdc }),
          amount: literal({ type: "amount", value: parseAmount("0.1", SOL) }),
        },
        { slippagePct: 3 },
      );
      const signs = async (graph: unknown): Promise<void> => {
        expect(await run(graph)).toEqual(ok);
        expect(confirmations.asked).toEqual([]);
      };
      /** One dialog, declined: nothing was signed. */
      const asks = async (graph: unknown): Promise<void> => {
        const before = current().ctx.pipeline.store.list().length;
        confirmations.answer = "decline";
        expect((await run(graph)).status).toBe("failed");
        confirmations.answer = "approve";
        expect(confirmations.asked).toHaveLength(1);
        expect(current().ctx.pipeline.store.list()).toHaveLength(before);
      };

      const id = await save([native]);
      await signs(transfer("0.02"));
      expect(await balance(savings.address)).toBe(20_000_000n);
      await asks(transfer("0.2"));
      await asks(buy);
      await save([native, { token: USDC_MINT, buyOnly: true }], id);
      await signs(buy);
      expect(await balance(main.address, usdc)).toBeGreaterThan(1_000_000n);
      await asks(transfer("1", usdc));

      const view = () => current().ctx.ruleService.list()[0];
      const { spentToday, expiresAt } = { ...view()?.caps[0], ...view() };
      await first.close({ keep: true });
      const second = await start(undefined, first.dir);
      const keystore = second.ctx.vaults.forChain("solana");
      expect(view()).toMatchObject({ id, state: "paused", expiresAt });
      expect(keystore.holdsGrant(id)).toBe(false);
      expect((await run(transfer("0.02"))).status).toBe("failed");
      const resumed = await second.call("POST", "/api/v1/auto-signing/resume", {
        vault: "mainnet",
        rules: [id],
        schedules: [],
        password: TEST_MAINNET_PASSWORD,
      });
      expect(resumed.statusCode, resumed.body).toBe(200);
      expect(view()).toMatchObject({ state: "active", expiresAt });
      expect(view()?.caps[0]?.spentToday).toBe(spentToday);
      await signs(transfer("0.02"));
      expect(await balance(savings.address)).toBe(40_000_000n);
      expect(keystore.status().state).toBe("locked");
      await asks(transfer("0.2"));
    }, 300_000);

    it("signs nothing that fails its simulation", async () => {
      await start();
      await newWallets("normal");
      expect((await run(transfer("50"))).status).toBe("failed");
      expect(confirmations.asked).toEqual([]);
      expect(current().ctx.pipeline.store.list()).toEqual([]);
    }, 120_000);

    it.each(["before broadcast", "after it landed"] as const)(
      "a transfer that crashed %s lands once, and is never signed again",
      async (crash) => {
        const first = await start();
        // The same clients the runner made, with a broadcast that never returns.
        const real = new KitSolanaTxChain(first.ctx.solana);
        vi.spyOn(KitSolanaTxChain.prototype, "broadcast").mockImplementationOnce(
          async (key, wire) => {
            if (crash === "after it landed") {
              await KitSolanaTxChain.prototype.broadcast.call(real, key, wire);
            }
            return new Promise<void>(() => undefined);
          },
        );
        await newWallets("none");
        const graph = transfer("0.3");
        const runId = await begin(graph);
        let signature: string | undefined;
        await vi.waitFor(() => {
          signature = first.ctx.pipeline.store.list({ runId }).map(solanaTx)[0]?.hash;
          expect(signature).toBeDefined();
        }, 60_000);
        if (crash === "after it landed") {
          await vi.waitFor(async () => {
            expect(await balance(savings.address)).toBe(300_000_000n);
          }, 60_000);
        }
        await first.close({ keep: true });

        const second = await start(undefined, first.dir);
        await second.call("POST", "/api/v1/keystore/mainnet/unlock", {
          password: TEST_MAINNET_PASSWORD,
        });
        const sign = vi.spyOn(second.ctx.vaults.forChain("solana"), "signSolanaTransaction");
        const resumed = await second.call("POST", `/api/v1/runs/${runId}/resume`, {
          graph,
          triggerId: "start",
          mode: "mainnet",
        });
        expect(resumed.statusCode, resumed.body).toBe(200);
        expect(await runs.finished(runId)).toEqual(ok);
        expect(sign).not.toHaveBeenCalled();
        expect(confirmations.asked).toEqual([]);
        expect(second.ctx.pipeline.store.list().map(solanaTx)).toMatchObject([
          { hash: signature, state: "confirmed" },
        ]);
        expect(await balance(savings.address)).toBe(300_000_000n);
        vi.restoreAllMocks();
      },
      180_000,
    );
  },
);
