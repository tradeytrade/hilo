import type { TokenAccount } from "@hilo/chain";
import { GraphSchema, type SolanaAddress } from "@hilo/graph";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startTestRunner, TEST_PASSWORD, type TestRunner } from "../testing/runner";
import type { TxRow } from "../tx/tx-store";
import {
  WalletChecker,
  checkedChains,
  historyTokens,
  type BalanceReads,
  type KnownToken,
} from "./wallet-check";
import { WalletRemovals, reasonOf, type ScheduleUse } from "./wallet-removals";
import type { WalletRow } from "./wallet-service";

const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

/** Reads where every network is empty, unless a test says otherwise. */
class FakeReads implements BalanceReads {
  native = new Map<string, bigint>();
  tokens = new Map<string, bigint>();
  accounts = new Map<string, TokenAccount[]>();
  failing = new Set<string>();
  asked: string[] = [];

  #ask(chain: string): void {
    this.asked.push(chain);
    if (this.failing.has(chain)) {
      throw new Error(`The RPC for ${chain} failed while reading a balance.`);
    }
  }
  evmNative(chain: string): Promise<bigint> {
    this.#ask(chain);
    return Promise.resolve(this.native.get(chain) ?? 0n);
  }
  evmToken(chain: string, _owner: string, token: string): Promise<bigint> {
    this.#ask(chain);
    return Promise.resolve(this.tokens.get(`${chain}:${token.toLowerCase()}`) ?? 0n);
  }
  evmDecimals(): Promise<number> {
    return Promise.resolve(6);
  }
  solanaNative(chain: string): Promise<bigint> {
    this.#ask(chain);
    return Promise.resolve(this.native.get(chain) ?? 0n);
  }
  solanaTokenAccounts(chain: string): Promise<TokenAccount[]> {
    this.#ask(chain);
    return Promise.resolve(this.accounts.get(chain) ?? []);
  }
}

const tokenAccount = (raw: bigint): TokenAccount => ({
  account: "Acc1111111111111111111111111111111111111111" as SolanaAddress,
  mint: "Mint111111111111111111111111111111111111111" as SolanaAddress,
  program: "token",
  raw,
  decimals: 6,
  lamports: 2_039_280n,
  frozen: false,
});

describe("removing wallets (ADR-0025)", () => {
  let runner: TestRunner;
  let reads: FakeReads;

  beforeEach(async () => {
    reads = new FakeReads();
    runner = await startTestRunner({}, { reads });
    await runner.setUpVault();
  });

  afterEach(async () => {
    await runner.close();
  });

  const removals = (
    options: {
      unsettled?: (id: string) => TxRow[];
      schedules?: ScheduleUse[];
      traded?: Map<string, KnownToken[]>;
    } = {},
  ): WalletRemovals =>
    new WalletRemovals({
      wallets: runner.ctx.wallets,
      checker: new WalletChecker(reads, () => options.traded ?? new Map<string, KnownToken[]>()),
      unsettled: options.unsettled ?? (() => []),
      schedules: () => options.schedules ?? [],
    });

  const two = (): [WalletRow, WalletRow] => [
    runner.ctx.wallets.create("Main"),
    runner.ctx.wallets.create("Spare"),
  ];

  it("checks every testnet and mainnet of the family, and never a local fork", () => {
    expect(checkedChains("evm")).toEqual([
      "base-sepolia",
      "arbitrum-sepolia",
      "op-sepolia",
      "polygon-amoy",
      "bnb-testnet",
      "sepolia",
      "base",
      "arbitrum",
      "optimism",
      "polygon",
      "bnb",
      "ethereum",
    ]);
    expect(checkedChains("solana")).toEqual(["solana-devnet", "solana"]);
  });

  it("wipes the removed wallet's key from the rules that held it, and no other", async () => {
    const [main, spare] = two();
    const { ruleService, keystore } = runner.ctx;
    const { id } = await ruleService.everything(
      { vault: "development", overrideLimits: false, hours: 24 },
      TEST_PASSWORD,
    );
    expect(keystore.holdsGrant(id, spare.address)).toBe(true);
    expect(await runner.ctx.removals.remove(spare.id)).toMatchObject({ removed: true });
    expect(keystore.holdsGrant(id, spare.address)).toBe(false);
    expect(keystore.holdsGrant(id, main.address)).toBe(true);
  });

  it("removes an empty wallet, keeps its index unused, and restores it as it was", async () => {
    const [, spare] = two();
    const result = await removals().remove(spare.id);
    expect(result).toMatchObject({ removed: true, blockers: [] });
    expect(result.check?.networks).toHaveLength(12);
    expect(runner.ctx.wallets.list().map(({ label }) => label)).toEqual(["Main"]);
    expect(runner.ctx.wallets.archived()).toMatchObject([{ id: spare.id, index: 1 }]);

    // A new wallet never takes the removed one's index.
    expect(runner.ctx.wallets.create("Next").index).toBe(2);
    // A run, or anything else, that reaches it hears where to restore it.
    expect(() => runner.ctx.wallets.get(spare.id)).toThrow(
      "Spare was removed from Hilo. Restore it under Wallets › Removed wallets to use it again.",
    );
    // Back with the same index and address; a label taken meanwhile gets a number.
    runner.ctx.wallets.create("Spare");
    expect(runner.ctx.wallets.restore(spare.id)).toEqual({
      ...spare,
      label: "Spare 2",
    });
    expect(runner.ctx.wallets.archived()).toEqual([]);
  });

  it("keeps a wallet with dust on one network only, and says where", async () => {
    const [, spare] = two();
    reads.native.set("polygon-amoy", 1n);
    const result = await removals().remove(spare.id);
    expect(result.removed).toBe(false);
    const states = result.check?.networks.map(({ chain, state }) => [chain, state]);
    expect(states?.filter(([, state]) => state !== "empty")).toEqual([["polygon-amoy", "holds"]]);
    expect(reasonOf(spare, result)).toBe(
      "Spare still holds 0.000000000000000001 POL on Polygon Amoy. Move it out first.",
    );
    expect(runner.ctx.wallets.list()).toHaveLength(2);
  });

  it("looks for listed tokens, and for tokens the wallet traded, on mainnet too", async () => {
    const [, spare] = two();
    // USDC on Base mainnet is listed; this one only the history names.
    const traded = "0x1111111111111111111111111111111111111111";
    reads.tokens.set(`base:${USDC_BASE.toLowerCase()}`, 2_500_000n);
    reads.tokens.set(`arbitrum:${traded}`, 1_000_000n);
    const review = await removals({
      traded: new Map([["arbitrum", [{ address: traded, symbol: "PLAY", decimals: undefined }]]]),
    }).review(spare.id);
    const holding = review.check?.networks.filter(({ state }) => state === "holds");
    expect(holding?.map(({ chain, holdings }) => [chain, holdings])).toEqual([
      ["base", ["2.5 USDC"]],
      ["arbitrum", ["1 PLAY"]],
    ]);
  });

  it("reads a fork's trades as its mainnet's tokens", () => {
    const found = historyTokens([
      {
        chainKey: "anvil-base-fork",
        lines: [
          ["Token paid", "ETH (native coin)"],
          ["Token received", `USDC (${USDC_BASE})`],
        ],
      },
      {
        chainKey: "base-sepolia",
        lines: [["Token", "PLAY (0x2222222222222222222222222222222222222222)"]],
      },
      { chainKey: "solana-devnet", lines: [["Token", "BONK (Mint111)"]] },
    ]);
    expect([...found.keys()]).toEqual(["base", "base-sepolia"]);
    expect(found.get("base")).toEqual([
      { address: USDC_BASE, symbol: "USDC", decimals: undefined },
    ]);
  });

  it("does not remove a wallet while a network cannot be checked", async () => {
    const [, spare] = two();
    reads.failing.add("bnb");
    const result = await removals().remove(spare.id);
    expect(result.removed).toBe(false);
    expect(result.check?.networks.find(({ chain }) => chain === "bnb")).toMatchObject({
      state: "unchecked",
      problem: "The RPC for bnb failed while reading a balance.",
    });
    expect(reasonOf(spare, result)).toBe(
      "BNB Chain could not be checked, so Spare stays. Try again in a minute.",
    );
  });

  it("counts empty token accounts on Solana, and offers to close them only on Devnet", async () => {
    runner.ctx.wallets.create("Main", "solana");
    const spare = runner.ctx.wallets.create("Spare", "solana");
    reads.accounts.set("solana-devnet", [tokenAccount(0n)]);
    reads.accounts.set("solana", [tokenAccount(0n), tokenAccount(5_000_000n)]);
    const review = await removals().review(spare.id);
    expect(review.removable).toBe(false);
    expect(review.check?.networks).toEqual([
      {
        chain: "solana-devnet",
        name: "Solana Devnet",
        version: "testnet",
        state: "holds",
        holdings: [],
        emptyAccounts: { count: 1, rent: "0.00203928 SOL", closable: true },
      },
      {
        chain: "solana",
        name: "Solana",
        version: "mainnet",
        state: "holds",
        holdings: ["5 of token Mint…1111"],
        emptyAccounts: { count: 1, rent: "0.00203928 SOL", closable: false },
      },
    ]);
  });

  it("names every blocker: a pending transaction, a schedule, the last wallet", async () => {
    const [main] = two();
    const solo = runner.ctx.wallets.create("Solo", "solana");
    const script = GraphSchema.parse({
      schemaVersion: 1,
      id: "scr_pay",
      name: "Pay",
      settings: {},
      edges: [],
      nodes: [
        {
          id: "w",
          type: "action.transfer",
          position: { x: 0, y: 0 },
          literals: { from: { family: "evm", id: main.id, address: main.address, label: "Main" } },
        },
      ],
    });
    const pending = {
      chainKey: "base-sepolia",
      summary: { title: "Send 0.1 ETH", lines: [] },
    } as unknown as TxRow;
    const rules = removals({
      unsettled: (id) => (id === main.id ? [pending] : []),
      schedules: [{ scriptName: "Pay", walletId: "someone-else", graph: script }],
    });
    expect(rules.blockers(main).map(({ message }) => message)).toEqual([
      '"Send 0.1 ETH" on Base Sepolia is not settled yet. Wait until it is, or speed it up or cancel it in Run History.',
      'The schedule of "Pay" uses Main. Delete that schedule first, in the Schedules tab.',
    ]);
    expect(rules.blockers(solo).map(({ message }) => message)).toEqual([
      "Solo is your only Solana wallet. Create another one before removing it.",
    ]);
    // Blocked without reading a single network.
    const result = await rules.remove(main.id);
    expect(result.removed).toBe(false);
    expect(reads.asked).toEqual([]);
  });

  it("checks again when removing, whatever an earlier check said", async () => {
    const [, spare] = two();
    const rules = removals();
    expect((await rules.review(spare.id)).removable).toBe(true);
    reads.native.set("sepolia", 5n);
    expect((await rules.remove(spare.id)).removed).toBe(false);
  });

  it("answers the editor through the routes", async () => {
    const [, spare] = two();
    reads.native.set("base", 10n ** 15n);
    const checked = (await runner.call("POST", `/api/v1/wallets/${spare.id}/removal/check`)).json<{
      removable: boolean;
      reason: string;
      note: string;
    }>();
    expect(checked).toMatchObject({
      removable: false,
      reason: "Spare still holds 0.001 ETH on Base. Move it out first.",
    });
    expect(checked.note).toMatch(/^EVM networks cannot list every token/);
    reads.native.clear();
    const archived = await runner.call("POST", `/api/v1/wallets/${spare.id}/archive`);
    expect(archived.json()).toMatchObject({ removed: true });
    expect(
      (await runner.call("GET", "/api/v1/wallets")).json<{ archived: { id: string }[] }>().archived,
    ).toMatchObject([{ id: spare.id }]);
    expect((await runner.call("POST", `/api/v1/wallets/${spare.id}/restore`)).statusCode).toBe(200);
  });
});
