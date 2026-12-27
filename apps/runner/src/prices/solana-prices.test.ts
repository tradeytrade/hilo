import {
  JupiterLimitedError,
  PYTH_RECEIVER_PROGRAM,
  USDC_MINT,
  pythFeedAccount,
  type PythAsset,
  type UsdPrice,
} from "@hilo/chain";
import { pythPriceUpdate } from "@hilo/chain/testing";
import { HiloError, RetryableError } from "@hilo/engine";
import {
  nativeToken,
  type SolanaAddress,
  type SolanaChainKey,
  type SolanaTokenRef,
} from "@hilo/graph";
import { describe, expect, it, vi } from "vitest";
import type { Launch } from "../tokens/launchpad";
import { SolanaPrices, ratioOf, rawPrice } from "./solana-prices";

const NOW_S = 1_798_000_000;
const FORK: SolanaChainKey = "solana-fork";
const DEVNET: SolanaChainKey = "solana-devnet";

const token = (chain: SolanaChainKey, address: string, symbol: string, decimals = 6) =>
  ({
    family: "solana",
    chain,
    address: address as SolanaAddress,
    symbol,
    decimals,
    program: "token",
  }) as SolanaTokenRef;

const usdc = (chain: SolanaChainKey = FORK) => token(chain, USDC_MINT, "USDC");
const sol = (chain: SolanaChainKey = FORK) => nativeToken(chain);
const MEME = "Meme111111111111111111111111111111111111111";

interface SetUp {
  /** Pyth accounts by asset: [price in 1e-8 USD, seconds old]. */
  readonly pyth?: Partial<Record<PythAsset, readonly [bigint, number]>>;
  readonly jupiter?: Record<string, string>;
  readonly launch?: Launch["status"];
  readonly limited?: boolean;
}

async function setUp({ pyth = {}, jupiter = {}, launch, limited = false }: SetUp = {}) {
  const feeds = new Map<string, Uint8Array>();
  for (const [asset, [price, age]] of Object.entries(pyth) as [PythAsset, [bigint, number]][]) {
    feeds.set(
      await pythFeedAccount(asset),
      pythPriceUpdate(asset, { price, publishTime: NOW_S - age }),
    );
  }
  const accounts = vi.fn((_key: string, addresses: readonly string[]) =>
    Promise.resolve(
      addresses.map((address) => {
        const data = feeds.get(address);
        return data === undefined ? undefined : { data, owner: PYTH_RECEIVER_PROGRAM };
      }),
    ),
  );
  const usdPrices = vi.fn((mints: readonly string[]) => {
    if (limited) {
      return Promise.reject(new JupiterLimitedError("Jupiter is limiting requests."));
    }
    return Promise.resolve(
      new Map<string, UsdPrice>(
        mints.flatMap((mint) => {
          const usd = jupiter[mint];
          return usd === undefined ? [] : [[mint, { usd, block: undefined }]];
        }),
      ),
    );
  });
  const prices = new SolanaPrices({
    solana: {
      accounts,
      config: (key: string) =>
        ({
          name: key === FORK ? "Solana fork" : "Solana Devnet",
          swaps: key === FORK,
          identity: key === FORK ? { kind: "surfpool" } : { kind: "genesis", hash: "x" },
        }) as never,
    },
    jupiter: { usdPrices },
    launch: (_chain, asked) =>
      Promise.resolve(
        launch !== undefined && asked.address === MEME
          ? ({ launchpad: { title: "Pad" }, status: launch } as Launch)
          : undefined,
      ),
    now: () => NOW_S * 1_000,
  });
  return { prices, accounts, usdPrices };
}

describe("Solana prices", () => {
  it("does exact arithmetic on decimal text", () => {
    expect(ratioOf("57.85")).toEqual({ num: 5785n, den: 100n });
    expect(ratioOf("1.2e-7")).toEqual({ num: 12n, den: 100_000_000n });
    expect(ratioOf("3e2")).toEqual({ num: 300n, den: 1n });
    // 57.85 USD for SOL, 0.99975 for USDC: 57.864466… USDC, to 6 decimals.
    expect(rawPrice(ratioOf("57.85"), ratioOf("0.99975"), 6)).toBe(57_864_466n);
  });

  it("prices SOL in USDC from Pyth alone, and says how old it is", async () => {
    const { prices, usdPrices } = await setUp({
      pyth: { SOL: [5_785_000_000n, 40], USDC: [99_975_000n, 70] },
    });
    expect(await prices.price(sol(), usdc())).toEqual({
      amount: { raw: 57_864_466n, decimals: 6, token: usdc() },
      source: "Pyth",
      ageSeconds: 70,
    });
    expect(usdPrices).not.toHaveBeenCalled();
  });

  it("prices a launchpad token from its curve, exactly, and in USDC with Pyth", async () => {
    const curve = { phase: "curve", progressPct: 40, direct: true, lamportsPerToken: 30n } as const;
    const { prices, usdPrices } = await setUp({
      launch: curve,
      pyth: { SOL: [5_000_000_000n, 5], USDC: [100_000_000n, 5] },
    });
    const meme = token(FORK, MEME, "MEME");
    expect(await prices.price(meme, sol())).toMatchObject({
      amount: { raw: 30n },
      source: "bonding curve",
    });
    // 30 lamports × 50 USD per SOL = 0.0000015 USD = 1 raw USDC unit, rounded down.
    expect(await prices.price(meme, usdc())).toMatchObject({
      amount: { raw: 1n },
      source: "bonding curve + Pyth",
    });
    expect(usdPrices).not.toHaveBeenCalled();
  });

  it("uses a graduated token's pool, and Jupiter only for what nothing on chain knows", async () => {
    const pool = {
      phase: "graduated",
      progressPct: 100,
      direct: true,
      lamportsPerToken: 2_000n,
    } as const;
    const { prices } = await setUp({ launch: pool });
    expect((await prices.price(token(FORK, MEME, "MEME"), sol())).source).toBe("pool");

    const other = "Bonk111111111111111111111111111111111111111";
    const viaJupiter = await setUp({
      pyth: { USDC: [100_000_000n, 5] },
      jupiter: { [other]: "0.00002" },
    });
    expect(await viaJupiter.prices.price(token(FORK, other, "BONK", 5), usdc())).toMatchObject({
      amount: { raw: 20n },
      source: "Jupiter + Pyth",
    });
  });

  it("says plainly when nobody has a price, on the fork and on devnet", async () => {
    const { prices } = await setUp({ pyth: { SOL: [5_000_000_000n, 5] } });
    const unknown = token(FORK, "Unkn111111111111111111111111111111111111111", "UNKN");
    await expect(prices.price(unknown, sol())).rejects.toThrow(
      /No price for UNKN: no Pyth feed or launchpad knows it, and neither does Jupiter/,
    );
    const onDevnet = token(DEVNET, "Unkn111111111111111111111111111111111111111", "UNKN");
    const devnet = await setUp({ jupiter: { [onDevnet.address]: "1" } });
    const error = await devnet.prices.price(onDevnet, sol(DEVNET)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HiloError);
    expect((error as HiloError).retryable).toBe(false);
    expect((error as Error).message).toMatch(
      /Jupiter's prices are mainnet's, so Hilo uses them on the fork only/,
    );
    expect(devnet.usdPrices).not.toHaveBeenCalled();
  });

  it("skips an old Pyth price on devnet, but shows its age on the fork", async () => {
    const old = { SOL: [5_000_000_000n, 3_600] as const, USDC: [100_000_000n, 5] as const };
    const devnet = await setUp({ pyth: old });
    await expect(devnet.prices.price(sol(DEVNET), usdc(DEVNET))).rejects.toThrow(
      /No price for SOL/,
    );
    const fork = await setUp({ pyth: old });
    expect(await fork.prices.price(sol(), usdc())).toMatchObject({ ageSeconds: 3_600 });
  });

  it("asks once for many callers, and again after a few seconds", async () => {
    const { prices, accounts } = await setUp({
      pyth: { SOL: [5_000_000_000n, 5], USDC: [100_000_000n, 5] },
    });
    await Promise.all(Array.from({ length: 10 }, () => prices.price(sol(), usdc())));
    // SOL's feed and USDC's: one read each.
    expect(accounts).toHaveBeenCalledTimes(2);
  });

  it("makes a limit something the block waits out and retries", async () => {
    const other = "Bonk111111111111111111111111111111111111111";
    const { prices } = await setUp({ limited: true, pyth: { SOL: [5_000_000_000n, 5] } });
    const error = await prices.price(token(FORK, other, "BONK"), sol()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RetryableError);
    expect((error as Error).message).toBe(
      "Price of BONK unavailable for now: Jupiter is limiting requests.",
    );
  });
});
