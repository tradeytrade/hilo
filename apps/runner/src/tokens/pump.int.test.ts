import { USDC_MINT } from "@hilo/chain";
import { findSurfpool } from "@hilo/chain/testing";
import { parseAmount, type TokenRef } from "@hilo/graph";
import { describe, expect, it } from "vitest";
import { literal } from "../testing/onchain-harness";
import { FORK_URL, SOL, solanaScript, solanaWalletLiteral } from "../testing/solana-harness";
import { solanaSuite } from "../testing/solana-suite";

const OK = { status: "succeeded", message: undefined };

/** pump.fun's real programs, on a fork (ADR-0023 §2 and §4). */
describe.skipIf(findSurfpool() === undefined || FORK_URL === undefined)(
  "pump.fun on a mainnet fork",
  { timeout: 180_000 },
  () => {
    const { state, run, scheduled, output, balance, line, token } = solanaSuite(FORK_URL);
    const sol = (value: string) => literal({ type: "amount", value: parseAmount(value, SOL) });
    const wallet = () => solanaWalletLiteral(state.main);

    const create = (literals: Record<string, unknown> = {}) =>
      run(
        solanaScript(
          "scr_create",
          "token.create",
          { wallet: wallet(), name: "Hilo Curve", symbol: "CURVE", ...literals },
          { provider: "pumpfun" },
        ),
      );
    const created = async (literals: Record<string, unknown> = {}): Promise<TokenRef> => {
      expect(await create(literals)).toEqual(OK);
      return output("act", "token") as TokenRef;
    };
    const buying = (of: TokenRef, value: string) =>
      solanaScript("scr_buy", "action.buyToken", {
        wallet: wallet(),
        amount: sol(value),
        token: literal({ type: "token", value: of }),
      });
    const selling = (of: TokenRef, raw: bigint, receive?: TokenRef) =>
      solanaScript("scr_sell", "action.sellToken", {
        wallet: wallet(),
        amount: literal({ type: "amount", value: { raw, decimals: of.decimals, token: of } }),
        ...(receive === undefined ? {} : { receive: literal({ type: "token", value: receive }) }),
      });
    const graduating = (of: TokenRef) =>
      solanaScript("scr_grad", "token.graduate", {
        wallet: wallet(),
        token: literal({ type: "token", value: of }),
      });
    const received = () => BigInt((output("act", "received") as { raw: string }).raw);
    const held = (of: TokenRef) => balance(state.main.address, of);

    it("creates without buying, then buys and sells on the curve", async () => {
      const coin = await created();
      expect(coin).toMatchObject({ symbol: "CURVE", decimals: 6, program: "token-2022" });
      expect(line("Your first buy")).toBe("None");
      expect(line("Account rent")).toMatch(/^0\.0\d+ SOL/);
      expect(await held(coin)).toBe(0n);

      expect(await run(buying(coin, "1"))).toEqual(OK);
      expect(line("Route", 1)).toBe("pump.fun bonding curve (0 % of the way to graduation)");
      const bought = await held(coin);
      expect(bought).toBeGreaterThan(30_000_000_000_000n);
      expect(output("act", "received")).toMatchObject({ raw: bought.toString() });

      const before = await balance(state.main.address);
      expect(await run(selling(coin, bought / 2n))).toEqual(OK);
      expect(line("Route", 2)).toBe("pump.fun bonding curve (4 % of the way to graduation)");
      const raw = received();
      const gained = (await balance(state.main.address)) - before;
      // Everything but the network fee.
      expect(raw - gained).toBeGreaterThanOrEqual(5_000n);
      expect(raw - gained).toBeLessThan(5_010_000n);
      expect(raw).toBeGreaterThan(450_000_000n);

      expect((await run(selling(coin, 1_000_000n, await token(USDC_MINT)))).message).toMatch(
        /Jupiter does not know CURVE yet.*Use SOL/,
      );
      expect((await run(graduating(coin))).message).toMatch(/cannot graduate yet.*at 2 %/);
    });

    it("creates with the creator's first buy, and says when the texts do not fit", async () => {
      const coin = await created({ firstBuy: sol("1") });
      const bought = await held(coin);
      expect(output("act", "received")).toMatchObject({ raw: bought.toString() });
      expect(bought).toBeGreaterThan(30_000_000_000_000n);
      expect(line("Leaves your wallet")).toMatch(/^1\.0\d+ SOL$/);

      const { message } = await create({
        firstBuy: sol("1"),
        uri: `https://example.com/${"x".repeat(150)}`,
      });
      expect(message).toMatch(/\d+ bytes too long together.*leave First buy empty/);
      expect(state.confirmations.asked).toHaveLength(1);
    });

    it("graduates, and trades on PumpSwap when Jupiter does not know the token", async () => {
      await state.runner.ctx.solana.fundOnFork(state.main.address, 200n);
      const coin = await created({ firstBuy: sol("100") });
      expect((await run(selling(coin, 1_000_000n))).message).toMatch(
        /CURVE is moving from pump\.fun to its exchange.*Graduate Token/,
      );
      expect(await run(graduating(coin))).toEqual(OK);
      expect((await run(graduating(coin))).message).toMatch(/already graduated to PumpSwap/);

      const before = await held(coin);
      expect(await run(buying(coin, "0.5"))).toEqual(OK);
      expect(line("Route", 2)).toBe("PumpSwap, directly (graduated from pump.fun)");
      expect((await held(coin)) - before).toBeGreaterThan(0n);
      expect(await run(selling(coin, before / 10n))).toEqual(OK);
      expect(received()).toBeGreaterThan(1_000_000_000n);
    });

    it("a schedule may trade on the curve, within its grant", async () => {
      const coin = await created({ firstBuy: sol("0.5") });
      const amount = await held(coin);
      state.runner.ctx.limits.set("solana-fork", coin.address, {
        perTx: amount,
        perDay: amount,
      });
      const budgets = [
        { token: "native", symbol: "SOL", decimals: 9, perTx: 1n, total: 10_000_000n },
        { token: coin.address, symbol: "CURVE", decimals: 6, perTx: amount, total: amount },
      ];
      const refused = await scheduled(selling(coin, amount), { budgets });
      expect(refused.message).toMatch(/Swaps are not allowed/);
      const { status, message } = await scheduled(selling(coin, amount), { budgets, swaps: true });
      expect({ status, message }).toEqual(OK);
      expect(await held(coin)).toBe(0n);
    });
  },
);
