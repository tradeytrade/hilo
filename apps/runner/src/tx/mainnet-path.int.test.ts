import {
  V3_DEXES,
  evmForks,
  nativeUsdPrice,
  rpcConfig,
  startAnvil,
  type AnvilInstance,
  type RpcConfig,
} from "@hilo/chain";
import {
  STABLECOINS,
  nativeToken,
  networkOfChain,
  parseAmount,
  requireNetwork,
  type EvmTokenRef,
  type TokenRef,
} from "@hilo/graph";
import {
  defineChain,
  erc20Abi,
  maxUint256,
  parseEther,
  parseTransaction,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answerConfirmations,
  anvilClients,
  anvilRpc,
  literal,
  oneActionScript,
  walletLiteral,
  watchRuns,
  type Confirmations,
  type ScriptWallet,
} from "../testing/onchain-harness";
import {
  TEST_MAINNET_PASSWORD,
  TEST_PASSWORD,
  startTestRunner,
  type TestRunner,
} from "../testing/runner";
import type { LimitPreset } from "./mainnet-limits";
import { presetLimits } from "./mainnet-limits";
import { ViemTxChain, type TxChain } from "./tx-chain";
import { evmTx } from "./tx-store";

/**
 * The whole mainnet send path, on a local fork that says it is the real network: same chain ID, same
 * chain key, same vault, limits and code as a real transaction. Only the RPC address differs.
 *
 * ADR-0010 refuses real chain IDs on Hilo's own forks, because what is signed there is valid on the
 * real network. These tests may use them because every wallet comes from a random seed that is thrown
 * away with the test, so it never holds anything, and because anvil keeps what it is sent.
 */
const only = process.env.HILO_FORK_NETWORKS;
const mainnets = [...evmForks().map(({ fork }) => fork.network), "ethereum"]
  .filter((network) => only === undefined || only === "" || only.split(",").includes(network))
  .map((network) => {
    const config = rpcConfig(network);
    if (config?.network !== "mainnet") {
      throw new Error(`${network} is not a mainnet.`);
    }
    return config;
  });

it("runs on at least one network", () => {
  expect(mainnets).not.toEqual([]);
});

function startMainnetFork(config: RpcConfig): Promise<AnvilInstance> {
  const set = process.env[config.envVar];
  const forkUrl = set === undefined || set === "" ? config.defaultUrl : set;
  return startAnvil({ chainId: config.chainId, forkUrl, startupTimeoutMs: 120_000 });
}

const ok = { status: "succeeded", message: undefined };

describe.each(mainnets.map((config) => [config.name, config] as const))(
  "%s mainnet, on a fork",
  (_name, config) => {
    const key = config.key;
    const network = requireNetwork(networkOfChain(key)!.key);
    const coin = nativeToken(config.chainId);
    const stable = STABLECOINS[key] as EvmTokenRef & { address: Address };
    const router = V3_DEXES[key]!.router;
    // A tenth of what Careful sends with one click, and twice that much.
    const [click] = presetLimits("careful", network.key);
    const coins = (thousandths: bigint): string => String(Number(thousandths) / 1_000);
    const small = String(Number(click) / 10_000);
    const above = coins(click * 2n);

    let anvil: AnvilInstance;
    let client: PublicClient;
    let runner: TestRunner | undefined;
    let confirmations: Confirmations;
    let runs: ReturnType<typeof watchRuns>;
    let main: ScriptWallet;
    let savings: ScriptWallet;

    beforeAll(async () => {
      anvil = await startMainnetFork(config);
      client = anvilClients(
        anvil.rpcUrl,
        defineChain({
          id: config.chainId,
          name: config.name,
          nativeCurrency: { name: coin.symbol, symbol: coin.symbol, decimals: 18 },
          rpcUrls: { default: { http: [anvil.rpcUrl] } },
        }),
      ).publicClient;
    }, 240_000);

    afterAll(async () => {
      await (anvil as AnvilInstance | undefined)?.stop();
    });

    async function start(chain?: (real: TxChain) => TxChain, dir?: string): Promise<TestRunner> {
      expect(new URL(anvil.rpcUrl).hostname).toBe("127.0.0.1");
      const started = await startTestRunner(
        { [config.envVar]: anvil.rpcUrl },
        {
          pollMs: 100,
          ...(chain === undefined ? {} : { chain: (chains) => chain(new ViemTxChain(chains)) }),
        },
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
      const create = (label: string): ScriptWallet => {
        const { id, address } = ctx.wallets.getEvm(ctx.wallets.create(label, "evm", "mainnet").id);
        return { id, address, label };
      };
      main = create("Main");
      savings = create("Savings");
      await anvilRpc(client, "anvil_setBalance", [
        main.address,
        `0x${parseEther(coins(click * 10_000n)).toString(16)}`,
      ]);
    }

    function current(): TestRunner {
      if (runner === undefined) {
        throw new Error("No runner is started.");
      }
      return runner;
    }

    beforeEach(() => {
      runner = undefined;
    });
    afterEach(async () => {
      await runner?.close();
      await anvilRpc(client, "evm_setAutomine", [true]);
    });

    const script = (
      type: string,
      literals: Record<string, unknown>,
      settings: Record<string, unknown> = {},
    ): unknown => oneActionScript(`scr_${type}`, type, literals, settings, key);

    async function begin(graph: unknown): Promise<string> {
      confirmations.asked.length = 0;
      const started = await current().call("POST", "/api/v1/runs", {
        graph,
        triggerId: "start",
        mode: "mainnet",
      });
      expect(started.statusCode, started.body).toBe(200);
      return started.json<{ runId: string }>().runId;
    }
    const run = async (graph: unknown): ReturnType<typeof runs.finished> =>
      runs.finished(await begin(graph));

    const amountOf = (text: string, token: TokenRef): unknown =>
      literal({ type: "amount", value: parseAmount(text, token) });
    const rawOf = (raw: bigint, token: TokenRef): unknown =>
      literal({ type: "amount", value: { raw, decimals: token.decimals, token } });
    const transfer = (amount: unknown): unknown =>
      script("action.transfer", {
        from: walletLiteral(main),
        to: walletLiteral(savings),
        amount,
      });
    const buy = (amount: string): unknown =>
      script(
        "action.buyToken",
        {
          wallet: walletLiteral(main),
          token: literal({ type: "token", value: stable }),
          amount: amountOf(amount, coin),
        },
        { slippagePct: 2 },
      );
    const held = (owner: Address, token = stable.address): Promise<bigint> =>
      client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [owner],
      });
    const balance = (owner: Address): Promise<bigint> => client.getBalance({ address: owner });
    const nonce = (owner: Address): Promise<number> =>
      client.getTransactionCount({ address: owner });
    const stepUps = (): (string | undefined)[] => confirmations.asked.map(({ stepUp }) => stepUp);
    const line = (label: string): string | undefined =>
      confirmations.asked.at(-1)?.lines.find(([name]) => name === label)?.[1];

    it("sends its coin with one click, and asks for the mainnet password above the limit", async () => {
      await start();
      await newWallets("careful");
      expect(await run(transfer(amountOf(small, coin)))).toEqual(ok);
      expect(await balance(savings.address)).toBe(parseEther(small));
      expect(stepUps()).toEqual([undefined]);
      expect(line("Network")).toBe(config.name);
      const [sent] = current().ctx.pipeline.store.list().map(evmTx);
      expect(sent).toMatchObject({ chainKey: key, state: "confirmed" });
      const receipt = await client.getTransactionReceipt({ hash: sent!.hash });
      expect(receipt.status).toBe("success");

      confirmations.answer = "wait";
      const waiting = begin(transfer(amountOf(above, coin)));
      await vi.waitFor(() => {
        expect(current().ctx.broker.list()).toHaveLength(1);
      }, 60_000);
      const [asked] = current().ctx.broker.list();
      expect(asked?.stepUp).toContain(coin.symbol);
      const decide = (password?: string): Promise<void> =>
        current().ctx.broker.decide(asked?.id ?? "", {
          approve: true,
          digest: asked?.digest ?? "",
          password,
        });
      await expect(decide()).rejects.toThrow(/password/);
      await expect(decide(TEST_PASSWORD)).rejects.toThrow();
      expect(await nonce(main.address)).toBe(1);
      await decide(TEST_MAINNET_PASSWORD);
      expect(await runs.finished(await waiting)).toEqual(ok);
      expect(await balance(savings.address)).toBe(parseEther(small) + parseEther(above));
    }, 180_000);

    it("buys, sells, approves and sends its stablecoin with no password when there are no limits", async () => {
      await start();
      await newWallets("none");
      const before = await balance(main.address);
      expect(await run(buy(coins(click * 10n)))).toEqual(ok);
      expect(line("Route")).toMatch(new RegExp(`^${network.exchange}, [\\d.]+ % pool$`));
      const bag = await held(main.address);
      expect(bag).toBeGreaterThan(10n ** BigInt(stable.decimals));
      expect(stepUps()).toEqual([undefined]);

      const half = bag / 2n;
      const sell = script(
        "action.sellToken",
        { wallet: walletLiteral(main), amount: rawOf(half, stable) },
        { slippagePct: 2 },
      );
      expect(await run(sell)).toEqual(ok);
      expect(confirmations.asked.map(({ title }) => title.split(" ")[0])).toEqual([
        "Allow",
        "Swap",
      ]);
      expect(stepUps()).toEqual([undefined, undefined]);
      expect(await held(main.address)).toBe(bag - half);

      expect(await run(transfer(rawOf(half / 2n, stable)))).toEqual(ok);
      expect(await held(savings.address)).toBe(half / 2n);
      expect(stepUps()).toEqual([undefined]);

      const approve = (raw: bigint): unknown =>
        script("action.approveToken", {
          owner: walletLiteral(main),
          spender: literal({ type: "address", value: router }),
          amount: rawOf(raw, stable),
        });
      expect(await run(approve(7n))).toEqual(ok);
      expect(
        await client.readContract({
          address: stable.address,
          abi: erc20Abi,
          functionName: "allowance",
          args: [main.address, router],
        }),
      ).toBe(7n);
      const count = await nonce(main.address);
      expect((await run(approve(maxUint256))).message).toMatch(/unlimited/i);
      expect(await nonce(main.address)).toBe(count);
      expect(await balance(main.address)).toBeLessThan(before);
    }, 300_000);

    it("Normal sends more with one click, and signs nothing that fails its simulation", async () => {
      await start();
      await newWallets("normal");
      expect(await run(transfer(amountOf(coins(click * 20n), coin)))).toEqual(ok);
      expect(stepUps()).toEqual([undefined]);

      // The wallet holds no stablecoin, so this transfer would revert.
      const failed = await run(transfer(amountOf("1", stable)));
      expect(failed.status).toBe("failed");
      expect(confirmations.asked).toEqual([]);
      const tooMuch = await run(transfer(amountOf(coins(click * 1_000_000n), coin)));
      expect(tooMuch.status).toBe("failed");
      expect(confirmations.asked).toEqual([]);
      expect(await nonce(main.address)).toBe(1);
      expect(current().ctx.pipeline.store.list()).toHaveLength(1);
    }, 180_000);

    it("a rule signs what it covers, and nothing else, also after a restart", async () => {
      const first = await start();
      await newWallets("none");
      // The price behind the dollar cap: the feed must answer with its pair and decimals.
      const { timestamp } = await client.getBlock();
      const price = await nativeUsdPrice(first.ctx.chains, key, Number(timestamp) * 1_000);
      expect(price.answer).toBeGreaterThan(0n);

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
              networks: [key],
              wallets: [main.id],
              actions: ["transfer", "swap"],
              anyToken: false,
              caps: caps.map((cap) => ({ chain: key, ...cap })),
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
      const native = { token: "native", perTx: above, perDay: coins(click * 20n) };
      /** It ran without a dialog. */
      const signs = async (graph: unknown): Promise<void> => {
        expect(await run(graph)).toEqual(ok);
        expect(confirmations.asked).toEqual([]);
      };
      /** One dialog, declined: nothing was signed. */
      const asks = async (graph: unknown): Promise<void> => {
        const before = await nonce(main.address);
        confirmations.answer = "decline";
        expect((await run(graph)).status).toBe("failed");
        confirmations.answer = "approve";
        expect(confirmations.asked).toHaveLength(1);
        expect(await nonce(main.address)).toBe(before);
      };

      const id = await save([native]);
      await signs(transfer(amountOf(small, coin)));
      expect(await balance(savings.address)).toBe(parseEther(small));
      await asks(transfer(amountOf(coins(click * 3n), coin)));
      expect(line("Auto-signing")).toContain(`more than ${above} ${coin.symbol} per transaction`);
      await asks(buy(above));
      expect(await held(main.address)).toBe(0n);

      // Listed as only bought: it is bought, and then it does not leave.
      await save([native, { token: stable.address, buyOnly: true }], id);
      await signs(buy(above));
      const bag = await held(main.address);
      expect(bag).toBeGreaterThan(0n);
      await asks(transfer(rawOf(bag / 2n, stable)));

      const view = () => current().ctx.ruleService.list()[0];
      const { spentToday, expiresAt } = { ...view()?.caps[0], ...view() };
      await first.close({ keep: true });
      const second = await start(undefined, first.dir);
      const keystore = second.ctx.vaults.forChain(key);
      expect(view()).toMatchObject({ id, state: "paused", expiresAt });
      expect(keystore.holdsGrant(id)).toBe(false);
      const refused = await run(transfer(amountOf(small, coin)));
      expect(refused.status).toBe("failed");
      const resumed = await second.call("POST", "/api/v1/auto-signing/resume", {
        vault: "mainnet",
        rules: [id],
        schedules: [],
        password: TEST_MAINNET_PASSWORD,
      });
      expect(resumed.statusCode, resumed.body).toBe(200);
      expect(view()).toMatchObject({ state: "active", expiresAt });
      expect(view()?.caps[0]?.spentToday).toBe(spentToday);
      await signs(transfer(amountOf(small, coin)));
      expect(await balance(savings.address)).toBe(2n * parseEther(small));
      expect(keystore.status().state).toBe("locked");
      await asks(transfer(amountOf(coins(click * 3n), coin)));
    }, 300_000);

    describe("crash while sending, then resume", () => {
      const CRASHES = ["before broadcast", "in the mempool", "after inclusion"] as const;
      it.each(
        (["transfer", "swap"] as const).flatMap((kind) =>
          CRASHES.map((crash) => [kind, crash] as const),
        ),
      )(
        "%s, crashed %s: lands once, never signed again",
        async (kind, crash) => {
          const first = await start((real) =>
            Object.assign(Object.create(real) as TxChain, {
              broadcast: async (chainKey: string, raw: Hex): Promise<void> => {
                expect(parseTransaction(raw).chainId).toBe(config.chainId);
                if (crash === "in the mempool") {
                  await anvilRpc(client, "evm_setAutomine", [false]);
                }
                if (crash !== "before broadcast") {
                  await real.broadcast(chainKey, raw);
                }
                return new Promise<void>(() => undefined);
              },
            }),
          );
          await newWallets("none");
          const graph = kind === "transfer" ? transfer(amountOf(small, coin)) : buy(above);
          const runId = await begin(graph);
          let signed: Hex | undefined;
          await vi.waitFor(() => {
            signed = first.ctx.pipeline.store.list({ runId }).map(evmTx)[0]?.hash;
            expect(signed).toBeDefined();
          }, 60_000);
          await vi.waitFor(async () => {
            const pending = await client.getTransactionCount({
              address: main.address,
              blockTag: "pending",
            });
            expect(pending).toBe(crash === "before broadcast" ? 0 : 1);
          }, 60_000);
          await first.close({ keep: true });

          // The vault is locked again, and mainnet is still on.
          const second = await start(undefined, first.dir);
          await second.call("POST", "/api/v1/keystore/mainnet/unlock", {
            password: TEST_MAINNET_PASSWORD,
          });
          const sign = vi.spyOn(second.ctx.vaults.forChain(key), "signTransaction");
          const resumed = await second.call("POST", `/api/v1/runs/${runId}/resume`, {
            graph,
            triggerId: "start",
            mode: "mainnet",
          });
          expect(resumed.statusCode, resumed.body).toBe(200);
          if (crash === "in the mempool") {
            await anvilRpc(client, "evm_mine");
          }
          expect(await runs.finished(runId)).toEqual(ok);
          expect(sign).not.toHaveBeenCalled();
          expect(confirmations.asked).toEqual([]);
          const rows = second.ctx.pipeline.store.list().map(evmTx);
          expect(rows).toMatchObject([{ hash: signed, state: "confirmed" }]);
          expect(await nonce(main.address)).toBe(1);
          if (kind === "transfer") {
            expect(await balance(savings.address)).toBe(parseEther(small));
          } else {
            expect(await held(main.address)).toBeGreaterThan(0n);
          }
        },
        180_000,
      );
    });
  },
);
