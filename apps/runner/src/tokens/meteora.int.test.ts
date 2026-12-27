import { findSurfpool } from "@hilo/chain/testing";
import { parseAmount, type TokenRef } from "@hilo/graph";
import { describe, expect, it } from "vitest";
import { literal } from "../testing/onchain-harness";
import { FORK_URL, SOL, solanaScript, solanaWalletLiteral } from "../testing/solana-harness";
import { solanaSuite } from "../testing/solana-suite";

const OK = { status: "succeeded", message: undefined };

/** Meteora's real programs, on a fork: the second launchpad behind the same blocks. */
describe.skipIf(findSurfpool() === undefined || FORK_URL === undefined)(
  "Meteora DBC on a mainnet fork",
  { timeout: 180_000 },
  () => {
    const { state, run, output, balance, line } = solanaSuite(FORK_URL);
    const amount = (value: string) => literal({ type: "amount", value: parseAmount(value, SOL) });
    const wallet = () => solanaWalletLiteral(state.main);
    const create = (config: Record<string, unknown>, literals: Record<string, unknown> = {}) =>
      run(
        solanaScript(
          "scr_create",
          "token.create",
          { wallet: wallet(), name: "Hilo Curve", symbol: "DBC", ...literals },
          { provider: "meteora", ...config },
        ),
      );
    const step = (type: string, of: TokenRef, extra: Record<string, unknown> = {}) =>
      run(
        solanaScript("scr_step", type, {
          wallet: wallet(),
          token: literal({ type: "token", value: of }),
          ...extra,
        }),
      );
    const sell = (of: TokenRef, raw: bigint) =>
      run(
        solanaScript("scr_sell", "action.sellToken", {
          wallet: wallet(),
          amount: literal({ type: "amount", value: { raw, decimals: of.decimals, token: of } }),
        }),
      );
    const held = (of: TokenRef) => balance(state.main.address, of);
    const received = () => BigInt((output("act", "received") as { raw: string }).raw);

    it("makes a configuration once, launches on it, trades and graduates", async () => {
      expect(await create({ graduateAt: 5 }, { firstBuy: amount("1") })).toEqual(OK);
      const titles = () => state.confirmations.asked.map(({ title }) => title);
      expect(titles()).toEqual([
        "Create a Meteora curve configuration",
        "Create token DBC on Meteora, buying with 1 SOL",
      ]);
      expect(line("Graduates", 1)).toBe("At 5 SOL, to Meteora DAMM v2");
      expect(line("Trading fee", 1)).toBe("1 %, to this wallet and Meteora");
      const coin = output("act", "token") as TokenRef;
      const bought = await held(coin);
      expect(received()).toBe(bought);
      expect(bought).toBeGreaterThan(10n ** 14n);
      const info = await state.runner.ctx.solana.mintInfo(
        "solana-fork",
        coin.address as Parameters<typeof balance>[0],
      );
      expect(info).toMatchObject({ name: "Hilo Curve", supply: 10n ** 15n, authorities: {} });

      // The same settings again: no second configuration.
      expect(await create({ graduateAt: 5 })).toEqual(OK);
      expect(titles().slice(2)).toEqual(["Create token DBC on Meteora"]);
      expect(line("Configuration", 2)).toBe(line("Configuration", 1));

      const before = await balance(state.main.address);
      expect(await sell(coin, bought / 2n)).toEqual(OK);
      expect(line("Route", 3)).toBe("Meteora bonding curve (20 % of the way to graduation)");
      const fees = received() - ((await balance(state.main.address)) - before);
      expect(fees).toBeGreaterThanOrEqual(5_000n);
      expect(fees).toBeLessThan(5_010_000n);

      // More than the curve has left: it takes what it needs and the rest stays in the wallet.
      await state.runner.ctx.solana.fundOnFork(state.main.address, 50n);
      const rich = await balance(state.main.address);
      expect(await step("action.buyToken", coin, { amount: amount("20") })).toEqual(OK);
      expect(rich - (await balance(state.main.address))).toBeLessThan(6_000_000_000n);
      expect((await sell(coin, 1_000_000n)).message).toMatch(/DBC is moving from Meteora/);
      expect(await step("token.graduate", coin)).toEqual(OK);
      expect(line("Liquidity position", 5)).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
      expect((await step("token.graduate", coin)).message).toMatch(/already graduated to Meteora/);
      expect((await sell(coin, 1_000_000n)).message).toMatch(
        /cannot trade it on Meteora DAMM v2 directly/,
      );
    });

    it("uses a configuration you give it, and explains one it cannot use", async () => {
      expect(await create({ graduateAt: 1000 })).toEqual(OK);
      const configuration = line("Configuration", 1);
      expect(await create({ dbcConfig: configuration }, { symbol: "TWO" })).toEqual(OK);
      expect(line("Graduates", 2)).toBe("At 1000 SOL, to Meteora DAMM v2");

      expect((await create({ dbcConfig: state.main.address })).message).toMatch(
        /is not a Meteora DBC configuration/,
      );
      expect((await create({ dbcConfig: "nope" })).message).toMatch(/must be the address/);
      expect(state.confirmations.asked).toHaveLength(3);
    });
  },
);
