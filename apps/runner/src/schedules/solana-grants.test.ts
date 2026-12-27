import {
  associatedTokenAddress,
  JUPITER_PROGRAM_ADDRESS,
  PUMP_INSTRUCTIONS,
  PUMP_PROGRAM_ADDRESS,
} from "@hilo/chain";
import { GraphSchema, nativeToken, type SolanaAddress, type SolanaTokenRef } from "@hilo/graph";
import { address, createNoopSigner, type Instruction } from "@solana/kit";
import { getAssignInstruction, getTransferSolInstruction } from "@solana-program/system";
import {
  getApproveInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  getTransferCheckedInstruction,
  TOKEN_2022_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSolanaChain } from "../testing/fake-solana-chain";
import { startTestRunner, TEST_PASSWORD, type TestRunner } from "../testing/runner";
import { walletLiteral, watchRuns, type ScriptWallet } from "../testing/onchain-harness";
import { SOL, solanaWallet, solanaWalletLiteral } from "../testing/solana-harness";
import type { SolanaWalletOfIntent, SolanaWriteIntent } from "../tx/solana-pipeline";
import type { SolanaGrantScope } from "./grants";
import type { ScheduleView } from "./scheduler";

/** Public sample addresses (the Solana cookbook's vector). */
const FRIEND = "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv" as SolanaAddress;
const STRANGER = "7QPgyQwNLqnoSwHEuK8wKy2Y3Ani6EHoZRihTuWkwxbc" as SolanaAddress;
/** Any address will do as a mint here: nothing reads it. */
const MINT = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" as SolanaAddress;
const TOKEN: SolanaTokenRef = {
  ...nativeToken("solana-fork"),
  address: MINT,
  symbol: "TKN",
  decimals: 6,
  program: "token-2022",
};
const FEE = 5_000n;
const RENT = 2_039_280n;

describe("schedule grants on Solana (ADR-0022 §7)", () => {
  let runner: TestRunner;
  let chain: FakeSolanaChain;
  let wallet: SolanaWalletOfIntent;
  let asked: number;

  beforeEach(async () => {
    chain = new FakeSolanaChain();
    asked = 0;
    runner = await startTestRunner({}, { solanaChain: chain, pollMs: 5 });
    await runner.setUpVault();
    const { id } = solanaWallet(runner, "Main");
    const row = runner.ctx.wallets.getSolana(id);
    wallet = { id, index: row.index, address: row.address, label: row.label, vault: row.vault };
    runner.ctx.hub.add({
      send: (data) => {
        if ((JSON.parse(data) as { type: string }).type === "confirm") {
          asked += 1;
        }
      },
    });
    // The token used here needs a limit, or a scheduled run would be refused before its grant.
    runner.ctx.limits.set("solana-fork", MINT, { perTx: 10_000_000n, perDay: 100_000_000n });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await runner.close();
  });

  function scope(overrides: Partial<SolanaGrantScope> = {}): SolanaGrantScope {
    return {
      family: "solana",
      scriptId: "scr",
      graphHash: "hash",
      walletId: wallet.id,
      walletIndex: wallet.index,
      address: wallet.address,
      chainKey: "solana-fork",
      budgets: [
        { token: "native", symbol: "SOL", decimals: 9, perTx: 10_000_000n, total: 25_000_000n },
        { token: MINT, symbol: "TKN", decimals: 6, perTx: 1_000_000n, total: 1_500_000n },
      ],
      recipients: [FRIEND],
      swaps: true,
      ...overrides,
    };
  }

  async function granted(overrides: Partial<SolanaGrantScope> = {}): Promise<string> {
    const grant = await runner.ctx.grants.create(scope(overrides), 24, TEST_PASSWORD);
    runner.ctx.grants.bindRun("run-1", grant.id);
    return grant.id;
  }

  const signer = () => createNoopSigner(address(wallet.address));
  const pay = (to: SolanaAddress, amount: bigint): Instruction =>
    getTransferSolInstruction({ source: signer(), destination: address(to), amount });

  function intent(overrides: Partial<SolanaWriteIntent> = {}): SolanaWriteIntent {
    return {
      purpose: "transfer",
      chainKey: "solana-fork",
      wallet,
      to: FRIEND,
      instructions: [pay(FRIEND, 10_000_000n)],
      spends: [{ token: "native", amount: 10_000_000n }],
      title: "Send",
      lines: [],
      describe: ({ token, amount }) => `${amount.toString()} of ${token}`,
      ...overrides,
    };
  }

  /** A token transfer the way SolanaActions builds it, to `to`'s account. */
  async function tokenIntent(
    amount: bigint,
    to: SolanaAddress = FRIEND,
    owner: SolanaAddress = FRIEND,
  ): Promise<SolanaWriteIntent> {
    const destination = await associatedTokenAddress(to, TOKEN);
    return intent({
      instructions: [
        getCreateAssociatedTokenIdempotentInstruction({
          payer: signer(),
          ata: destination,
          owner: address(owner),
          mint: address(MINT),
          tokenProgram: TOKEN_2022_PROGRAM_ADDRESS,
        }),
        getTransferCheckedInstruction({
          source: await associatedTokenAddress(wallet.address, TOKEN),
          mint: address(MINT),
          destination,
          authority: signer(),
          amount,
          decimals: 6,
        }),
      ],
      spends: [{ token: MINT, amount }],
      rent: RENT,
    });
  }

  const jupiter = (): Instruction => ({
    programAddress: address(JUPITER_PROGRAM_ADDRESS),
    accounts: [],
    data: new Uint8Array([1]),
  });
  const swapIntent = (overrides: Partial<SolanaWriteIntent> = {}): SolanaWriteIntent =>
    intent({
      purpose: "swap",
      to: JUPITER_PROGRAM_ADDRESS,
      instructions: [jupiter()],
      receives: { token: MINT, amount: 500n },
      ...overrides,
    });
  const brings = (sol: bigint, tokens: bigint) => {
    chain.simulations = [
      { changes: { fee: FEE, sol, tokens: new Map([[MINT, { raw: tokens, decimals: 6 }]]) } },
    ];
  };

  let step = 0;
  /** Each call is a new step of the same scheduled run. */
  const send = (wanted: SolanaWriteIntent) =>
    runner.ctx.solanaPipeline.send(wanted, {
      runId: "run-1",
      stepKey: `s${String((step += 1))}`,
      seq: 0,
      confirmations: 1,
    });
  const spent = (token: string): string | undefined =>
    runner.ctx.grants.list()[0]?.budgets.find((budget) => budget.token === token)?.spent;

  it("signs inside the grant without asking, also after the vault auto-locked", async () => {
    const id = await granted();
    runner.ctx.keystore.lock("inactivity");
    const { tx } = await send(intent());
    expect(tx.state).toBe("confirmed");
    expect(asked).toBe(0);
    expect(spent("native")).toBe((10_000_000n + FEE).toString());
    expect(runner.ctx.keystore.holdsGrant(id)).toBe(true);
    expect(runner.ctx.keystore.status()).toMatchObject({ state: "locked" });
  });

  it("counts fees and rent toward the SOL total, not the amount per transaction", async () => {
    await granted();
    await send(await tokenIntent(1_000_000n));
    expect(spent("native")).toBe((RENT + FEE).toString());
    expect(spent(MINT)).toBe("1000000");
    await expect(send(await tokenIntent(600_000n))).rejects.toThrow(/TKN budget is used up/);
    // The full 0.01 SOL per transaction still fits beside them, twice.
    await send(intent());
    await send(intent());
    await expect(
      send(
        intent({
          instructions: [pay(FRIEND, 5_000_000n)],
          spends: [{ token: "native", amount: 5_000_000n }],
        }),
      ),
    ).rejects.toThrow(/SOL budget \(network fees and account rent included\) is used up/);
    expect(chain.sent).toHaveLength(3);
  });

  it("refuses what the grant does not cover, before signing", async () => {
    await granted({ swaps: false });
    const amount = 10_000_000n;
    const cases: [SolanaWriteIntent | Promise<SolanaWriteIntent>, RegExp][] = [
      [intent({ to: STRANGER, instructions: [pay(STRANGER, amount)] }), /not an allowed recipient/],
      // Says it pays a friend, but the instruction pays someone else.
      [intent({ instructions: [pay(STRANGER, amount)] }), /pays someone other than/],
      [intent({ instructions: [pay(FRIEND, amount + 1n)] }), /encoded amount differs/],
      [intent({ instructions: [pay(FRIEND, amount), pay(FRIEND, amount)] }), /not a single/],
      [
        intent({
          instructions: [
            pay(FRIEND, amount),
            getAssignInstruction({ account: signer(), programAddress: address(STRANGER) }),
          ],
        }),
        /instruction the grant does not know/,
      ],
      [
        intent({
          instructions: [
            getApproveInstruction({
              source: address(MINT),
              delegate: address(STRANGER),
              owner: signer(),
              amount: 1n,
            }),
          ],
        }),
        /instruction the grant does not know/,
      ],
      [tokenIntent(1n, STRANGER), /pays someone other than/],
      [tokenIntent(1n, FRIEND, STRANGER), /opens an account for someone other/],
      [
        intent({
          instructions: [pay(FRIEND, amount + 1n)],
          spends: [{ token: "native", amount: amount + 1n }],
        }),
        /more SOL than the grant allows per transaction/,
      ],
      [swapIntent(), /Swaps are not allowed/],
      [intent({ purpose: "revoke" }), /not something a schedule can do/],
      [intent({ chainKey: "solana-devnet" }), /covers .* on solana-fork only/],
    ];
    for (const [wanted, message] of cases) {
      brings(0n, 500n);
      await expect(send(await wanted), String(message)).rejects.toThrow(message);
    }
    expect(chain.sent).toEqual([]);
    expect(spent("native")).toBe("0");
  });

  it("swaps when the simulated changes are what was declared", async () => {
    await granted();
    brings(-10_000_000n, 600n);
    await send(swapIntent());
    expect(asked).toBe(0);

    // Less arrives than the minimum; a budgeted token leaves undeclared; nothing is promised.
    brings(-10_000_000n, 499n);
    await expect(send(swapIntent())).rejects.toThrow(/less than the minimum/);
    brings(-10_000_001n, 600n);
    await expect(send(swapIntent())).rejects.toThrow(/more than this step declared/);
    brings(-10_000_000n, 600n);
    const { receives: _promised, ...silent } = swapIntent();
    await expect(send(silent)).rejects.toThrow(/does not say what must arrive/);
    await expect(
      send(
        swapIntent({
          instructions: [
            jupiter(),
            getAssignInstruction({ account: signer(), programAddress: address(STRANGER) }),
          ],
        }),
      ),
    ).rejects.toThrow(/instruction the grant does not allow/);
    // A launchpad trade is a swap too, but nothing else of its program is.
    const pump = (data: readonly number[]): SolanaWriteIntent =>
      swapIntent({
        to: PUMP_PROGRAM_ADDRESS,
        instructions: [{ programAddress: PUMP_PROGRAM_ADDRESS, data: Uint8Array.from(data) }],
      });
    await expect(send(pump(PUMP_INSTRUCTIONS.createV2))).rejects.toThrow(
      /instruction the grant does not allow/,
    );
    await expect(send(swapIntent({ to: STRANGER }))).rejects.toThrow(/Swaps are not allowed/);
    // Wrapped SOL or any other token without a budget may not leave.
    await expect(
      send(swapIntent({ spends: [...swapIntent().spends, { token: STRANGER, amount: 1n }] })),
    ).rejects.toThrow(/no spending limit set.*cannot ask for your vault password/);
    expect(chain.sent).toHaveLength(1);
  });

  it("never asks for the password: above the global limit is refused", async () => {
    runner.ctx.limits.set("solana-fork", "native", { perTx: 1n, perDay: 1n });
    await granted();
    await expect(send(intent())).rejects.toThrow(/cannot ask for your vault password/);
    expect(asked).toBe(0);
  });

  it("ends with a manual lock, and its key never signs for another wallet", async () => {
    const id = await granted();
    const other = runner.ctx.wallets.getSolana(solanaWallet(runner, "Other").id);
    await expect(
      send(
        intent({
          wallet: {
            id: other.id,
            index: other.index,
            address: other.address,
            label: "Other",
            vault: other.vault,
          },
          instructions: [
            getTransferSolInstruction({
              source: createNoopSigner(address(other.address)),
              destination: address(FRIEND),
              amount: 10_000_000n,
            }),
          ],
        }),
      ),
    ).rejects.toThrow(/The grant covers/);
    // Even a grant for one wallet with another's ID is stopped by the keystore.
    await expect(
      runner.ctx.grants.create(scope({ address: other.address }), 24, TEST_PASSWORD),
    ).rejects.toThrow(/does not belong to the vault/);

    runner.ctx.keystore.lock();
    expect(runner.ctx.keystore.holdsGrant(id)).toBe(false);
    await expect(send(intent())).rejects.toThrow(/grant has ended/);
  });

  describe("scheduling a Solana script", () => {
    const graph = (wallets: Record<string, unknown>, network = "solana-fork") =>
      GraphSchema.parse({
        schemaVersion: 1,
        id: "scr_watch",
        name: "Watch SOL",
        settings: { chainDefault: network },
        nodes: [
          {
            id: "watch",
            type: "trigger.onBalanceChange",
            position: { x: 0, y: 0 },
            config: { pollSeconds: 5 },
            literals: wallets,
          },
        ],
        edges: [],
      });
    const schedule = async (
      script: unknown,
      grant: Record<string, unknown> = {},
    ): ReturnType<TestRunner["call"]> => {
      await runner.call("PUT", "/api/v1/scripts/scr_watch", script);
      return runner.call("POST", "/api/v1/schedules", {
        scriptId: "scr_watch",
        triggerId: "watch",
        grant: {
          walletId: wallet.id,
          budgets: [{ token: "native", perTx: "0.01", total: "0.05" }],
          recipients: [FRIEND],
          ownWallets: true,
          swaps: false,
          hours: 1,
          ...grant,
        },
        password: TEST_PASSWORD,
        graph: script,
      });
    };
    const main = () =>
      solanaWalletLiteral({ id: wallet.id, address: wallet.address, label: wallet.label });

    it("grants in SOL, names the network, and watches a Solana balance", async () => {
      const created = await schedule(graph({ wallet: main() }));
      expect(created.statusCode, created.body).toBe(200);
      const view = created.json<ScheduleView>();
      expect(view).toMatchObject({ state: "active", mode: "fork", network: "solana" });
      expect(view.grant).toMatchObject({
        address: wallet.address,
        chainKey: "solana-fork",
        budgets: [{ symbol: "SOL", decimals: 9, perTx: "10000000", total: "50000000" }],
        recipients: [FRIEND, wallet.address],
      });
      const balanceOf = vi
        .spyOn(runner.ctx.solana, "balanceOf")
        .mockResolvedValue({ raw: 7n, decimals: 9, token: SOL });
      await runner.ctx.scheduler.poll(view.id);
      expect(balanceOf).toHaveBeenCalledWith(wallet.address, SOL);
      expect(runner.ctx.scheduler.list()[0]?.watch).toMatchObject({ candidate: "7" });
    });

    it("granted again after the script changed network, it runs on the new one", async () => {
      const created = (await schedule(graph({ wallet: main() }))).json<ScheduleView>();
      expect(created).toMatchObject({ mode: "fork", grant: { chainKey: "solana-fork" } });

      const moved = graph({ wallet: main() }, "solana-devnet");
      await runner.call("PUT", "/api/v1/scripts/scr_watch", moved);
      const resumed = await runner.call("POST", `/api/v1/schedules/${created.id}/resume`, {
        password: TEST_PASSWORD,
        graph: moved,
      });
      expect(resumed.statusCode, resumed.body).toBe(200);
      expect(resumed.json()).toMatchObject({
        state: "active",
        mode: "testnet",
        network: "solana",
        grant: { chainKey: "solana-devnet" },
      });
      // The grant for the old network is gone.
      expect(runner.ctx.grants.list().map(({ chainKey }) => chainKey)).toEqual(["solana-devnet"]);

      // And the next run really starts there, watching the balance of that network.
      const runs = watchRuns(runner);
      const balanceOf = vi.spyOn(runner.ctx.solana, "balanceOf");
      for (const raw of [7n, 7n, 8n]) {
        balanceOf.mockResolvedValue({ raw, decimals: 9, token: SOL });
        await runner.ctx.scheduler.poll(created.id);
      }
      expect(balanceOf).toHaveBeenLastCalledWith(wallet.address, nativeToken("solana-devnet"));
      const runId = runner.ctx.scheduler.list()[0]?.lastRun?.runId ?? "";
      expect(await runs.finished(runId)).toEqual({ status: "succeeded", message: undefined });
      expect(runs.events.find(({ type }) => type === "run:started")).toMatchObject({
        mode: "testnet",
      });
    });

    it("granted again for a script that moved to EVM, it signs with an EVM wallet", async () => {
      const created = (await schedule(graph({ wallet: main() }))).json<ScheduleView>();
      const evm = (
        await runner.call("POST", "/api/v1/wallets", { label: "EVM" })
      ).json<ScriptWallet>();
      const moved = graph({ wallet: walletLiteral(evm) }, "base-sepolia");
      await runner.call("PUT", "/api/v1/scripts/scr_watch", moved);
      const resumed = await runner.call("POST", `/api/v1/schedules/${created.id}/resume`, {
        password: TEST_PASSWORD,
        graph: moved,
        grant: { ...created.request, walletId: evm.id, recipients: [] },
      });
      expect(resumed.statusCode, resumed.body).toBe(200);
      expect(resumed.json()).toMatchObject({
        mode: "testnet",
        network: "base",
        grant: { family: "evm", chainKey: "base-sepolia", address: evm.address },
      });
    });

    it("refuses wallets, recipients and swaps of the wrong network", async () => {
      const evm = (
        await runner.call("POST", "/api/v1/wallets", { label: "EVM" })
      ).json<ScriptWallet>();
      const script = graph({ wallet: main() });
      const refused = async (answer: ReturnType<typeof schedule>): Promise<string> => {
        const { statusCode, body } = await answer;
        expect(statusCode).toBe(400);
        return body;
      };
      expect(await refused(schedule(script, { walletId: evm.id }))).toMatch(/is an EVM wallet/);
      expect(await refused(schedule(script, { recipients: [evm.address] }))).toMatch(
        /is not an address of/,
      );
      expect(await refused(schedule(graph({ wallet: walletLiteral(evm) })))).toMatch(
        /wallet and token are of different networks/,
      );
      const devnet = graph({ wallet: main() }, "solana-devnet");
      expect(await refused(schedule(devnet, { swaps: true }))).toMatch(/Swaps are not available/);
      expect(runner.ctx.grants.list()).toEqual([]);
    });
  });

  it("limits are set, listed and removed per Solana network", async () => {
    vi.spyOn(runner.ctx.solana, "describeToken").mockResolvedValue({
      token: TOKEN,
    } as Awaited<ReturnType<typeof runner.ctx.solana.describeToken>>);
    const put = (chainKey: string, token: string) =>
      runner.call("PUT", "/api/v1/limits", {
        chain: chainKey,
        token,
        perTx: "2",
        perDay: "3.5",
        password: TEST_PASSWORD,
      });
    const list = async (chainKey: string) =>
      (await runner.call("GET", `/api/v1/limits?chain=${chainKey}`)).json<{
        limits: { token: string }[];
      }>().limits;
    expect(await list("solana-devnet")).toEqual([
      {
        token: "native",
        symbol: "SOL",
        perTx: "1",
        perDay: "5",
        passwordAbove: null,
        isDefault: true,
        spent: [],
      },
    ]);
    expect((await put("solana-devnet", MINT)).statusCode).toBe(200);
    expect((await list("solana-devnet"))[1]).toMatchObject({
      token: MINT,
      symbol: "TKN",
      perTx: "2",
      perDay: "3.5",
    });
    // The fork keeps its own, and an address of the other family is refused.
    expect((await list("solana-fork")).map(({ token }) => token)).toEqual(["native", MINT]);
    expect((await put("anvil-base-fork", MINT)).body).toMatch(/is not a token address of/);
    const removed = await runner.call("DELETE", "/api/v1/limits", {
      chain: "solana-devnet",
      token: MINT,
      password: TEST_PASSWORD,
    });
    expect(removed.statusCode).toBe(200);
    expect(await list("solana-devnet")).toHaveLength(1);
  });
});
