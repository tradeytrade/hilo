import {
  NoJupiterRouteError,
  type JupiterClient,
  type MintInfo,
  type SolanaClients,
} from "@hilo/chain";
import { nativeToken, type SolanaAddress } from "@hilo/graph";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { AccountRole, address, type Instruction } from "@solana/kit";
import { describe, expect, it, vi } from "vitest";
import type { LaunchStatus, Launchpad } from "./launchpad";
import { SwapRouter, type SwapRoute } from "./swap-router";

const COIN = "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv" as SolanaAddress;
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" as SolanaAddress;
const PROGRAM = "7QPgyQwNLqnoSwHEuK8wKy2Y3Ani6EHoZRihTuWkwxbc" as SolanaAddress;
const OWNER = { id: "w", index: 0, address: PROGRAM, label: "Main", vault: "development" as const };

/** Where each kind of token trades (ADR-0023 §4). Real programs are in `pump.int.test.ts`. */
describe("SwapRouter", () => {
  const side = (address: "native" | SolanaAddress, symbol: string): MintInfo =>
    ({
      token: { ...nativeToken("solana-fork"), address, symbol, decimals: 6 },
      accountSize: 165,
    }) as unknown as MintInfo;
  const sol = side("native", "SOL");
  const coin = side(COIN, "COIN");
  const usdc = side(USDC, "USDC");

  function setUp(
    status: Partial<LaunchStatus> | undefined,
    {
      known = true,
      swaps = true,
      instructions = [],
      existing = [],
    }: {
      known?: boolean;
      swaps?: boolean;
      instructions?: readonly Instruction[];
      existing?: readonly string[];
    } = {},
  ) {
    const launchpad: Launchpad = {
      title: "Pad",
      exchange: "PadSwap",
      graduationCreates: false,
      status: (_chain, mint) =>
        Promise.resolve(
          status === undefined || mint !== COIN
            ? undefined
            : { phase: "curve", progressPct: 62, direct: true, lamportsPerToken: 7n, ...status },
        ),
      trade: ({ minOut }, where) =>
        Promise.resolve({
          program: PROGRAM,
          instructions: [
            { programAddress: address(PROGRAM), data: Uint8Array.of(Number(minOut % 256n)) },
          ],
          rent: 10n,
          unwraps: where === "graduated",
        }),
      graduate: () => Promise.reject(new Error("not used here")),
    };
    const answer = <T>(value: T): Promise<T> =>
      known ? Promise.resolve(value) : Promise.reject(new NoJupiterRouteError("no route"));
    const jupiter = {
      build: () => answer({ quoted: 900n, route: "Orca", instructions, lookupTables: {} }),
      quote: () => answer(5n),
    } as unknown as JupiterClient;
    const solana = {
      config: () => ({ swaps }),
      requireProgram: () => Promise.resolve(),
      accountExists: (_chain: string, account: string) =>
        Promise.resolve(existing.includes(account)),
      describeToken: (_chain: string, mint: SolanaAddress) =>
        Promise.resolve({ ...side(mint, "MID"), accountSize: 175 }),
      rentExemption: (_chain: string, bytes: number) => Promise.resolve(BigInt(bytes)),
    } as unknown as SolanaClients;
    const preview = vi.fn(() =>
      Promise.resolve({ fee: 0n, sol: 990n, tokens: new Map([[COIN, { raw: 2_000n }]]) }),
    );
    const router = new SwapRouter(solana, jupiter, { preview } as never, [launchpad]);
    const route = (pay: MintInfo, get: MintInfo, wrapped = 0n): Promise<SwapRoute> =>
      router.route({
        chainKey: "solana-fork",
        owner: OWNER,
        pay,
        get,
        amount: 100n,
        slippagePct: 10,
        wrapped,
      });
    return { route };
  }

  it("trades against SOL on the curve, quoted by a simulation", async () => {
    const { route } = setUp({});
    const text = "Pad bonding curve (62 % of the way to graduation)";
    expect(await route(sol, coin)).toMatchObject({ quoted: 2_000n, minOut: 1_800n, text });
    // The proceeds are what arrives plus the deposits; wrapped SOL stays where it is.
    expect(await route(coin, sol, 400n)).toMatchObject({ quoted: 1_000n, minOut: 900n, text });
  });

  it("asks Jupiter for other pairs, other tokens and once graduated", async () => {
    const text = "Jupiter: Orca";
    expect(await setUp({}).route(coin, usdc)).toMatchObject({ text });
    expect(await setUp(undefined).route(sol, coin)).toMatchObject({ text });
    expect(await setUp({ direct: false }).route(sol, coin)).toMatchObject({ text });
    const graduated = setUp({ phase: "graduated" });
    expect(await graduated.route(sol, coin)).toMatchObject({ text, unwraps: true });
  });

  it.each([{ known: false }, { swaps: false }])(
    "uses the exchange itself when Jupiter cannot help (%j)",
    async (options) => {
      const { route } = setUp({ phase: "graduated" }, options);
      const text = "PadSwap, directly (graduated from Pad)";
      // That route closes the wrapped SOL account: its 400 are not proceeds.
      expect(await route(coin, sol, 400n)).toMatchObject({ quoted: 600n, text });
      await expect(route(coin, usdc)).rejects.toThrow(/does not know COIN yet.*Use SOL/);
    },
  );

  describe("accounts a Jupiter route opens on the way", () => {
    const [middle, received, wrapped] = [
      "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T",
      "9n4nbM75f5Ui33ZbPYXn59EwSgE8CGsHtAeTH5YFeJ9E",
      "2wmVCSfPxGPjrnMMn7rchp4uaeoTqN39mXFC2zhPdri9",
    ] as const;
    const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
    const create = (account: string, owner: string, mint: string): Instruction => ({
      programAddress: address(ASSOCIATED_TOKEN_PROGRAM_ADDRESS),
      accounts: [OWNER.address, account, owner, mint].map((each) => ({
        address: address(each),
        role: AccountRole.WRITABLE,
      })),
      data: Uint8Array.of(1),
    });
    const instructions = [
      create(middle, OWNER.address, COIN),
      create(received, OWNER.address, USDC),
      create(wrapped, OWNER.address, "So11111111111111111111111111111111111111112"),
      {
        programAddress: address(TOKEN),
        accounts: [{ address: address(wrapped), role: AccountRole.WRITABLE }],
        data: Uint8Array.of(9),
      },
    ];

    it("declares the rent of the ones left open", async () => {
      const { route } = setUp(undefined, { instructions });
      // Not the received token's (declared apart), nor the wrapped SOL one, which is closed again.
      const { rent, passing } = await route(sol, usdc);
      expect(rent).toBe(175n);
      expect(passing).toMatchObject([{ token: { address: COIN }, rent: 175n }]);
    });

    it("declares nothing for one that is already there, or is not the wallet's", async () => {
      const there = setUp(undefined, { instructions, existing: [middle] });
      expect(await there.route(sol, usdc)).toMatchObject({ rent: 0n, passing: [] });
      const foreign = setUp(undefined, { instructions: [create(middle, COIN, COIN)] });
      expect(await foreign.route(sol, usdc)).toMatchObject({ rent: 0n, passing: [] });
    });
  });

  it("says when nobody can trade it", async () => {
    const { route } = setUp({ phase: "graduated", direct: false }, { known: false });
    await expect(route(coin, sol)).rejects.toThrow(/cannot trade it on PadSwap directly/);
  });

  it("refuses a token between its curve and its exchange", async () => {
    const { route } = setUp({ phase: "graduating" });
    await expect(route(usdc, coin)).rejects.toThrow(/COIN is moving from Pad to its exchange/);
  });

  it("says what a network without Jupiter can do", async () => {
    const { route } = setUp(undefined, { swaps: false });
    await expect(route(sol, coin)).rejects.toThrow(/only launchpad tokens can be traded/);
  });
});
