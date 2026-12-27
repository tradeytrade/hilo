import { findSurfpool } from "@hilo/chain/testing";
import { parseAmount, type TokenRef } from "@hilo/graph";
import { describe, expect, it } from "vitest";
import { literal } from "../testing/onchain-harness";
import { FORK_URL, SOL, solanaScript, solanaWalletLiteral } from "../testing/solana-harness";
import { solanaSuite } from "../testing/solana-suite";

const OK = { status: "succeeded", message: undefined };

describe.skipIf(findSurfpool() === undefined || FORK_URL === undefined)(
  "Token Holdings and Sell Batch on a mainnet fork",
  { timeout: 240_000 },
  () => {
    const { state, run, scheduled, output, balance, line, logs } = solanaSuite(FORK_URL);
    const wallet = () => solanaWalletLiteral(state.main);
    const create = async (symbol: string, provider: "pumpfun" | "native") => {
      const firstBuy = literal({ type: "amount", value: parseAmount("0.5", SOL) });
      const config = provider === "native" ? { supply: "1000" } : {};
      const script = solanaScript(
        "scr_create",
        "token.create",
        {
          wallet: wallet(),
          name: symbol,
          symbol,
          ...(provider === "pumpfun" ? { firstBuy } : {}),
        },
        { provider, ...config },
      );
      expect(await run(script)).toEqual(OK);
      return output("act", "token") as TokenRef;
    };
    /** Token Holdings wired into Sell Batch. */
    const sellAll = (config: Record<string, unknown> = {}) => {
      const script = solanaScript("scr", "action.sellBatch", { wallet: wallet() }, config) as {
        nodes: unknown[];
        edges: unknown[];
      };
      return {
        ...script,
        nodes: [
          ...script.nodes,
          {
            id: "held",
            type: "list.holdings",
            position: { x: 0, y: 0 },
            literals: { wallet: wallet() },
            config: {},
          },
        ],
        edges: [
          ...script.edges,
          {
            id: "list",
            from: { node: "held", pin: "tokens" },
            to: { node: "act", pin: "tokens" },
          },
        ],
      };
    };
    const held = (of: TokenRef) => balance(state.main.address, of);

    it("sells every holding with one approval, past the one nobody buys", async () => {
      const one = await create("ONE", "pumpfun");
      const stuck = await create("STUCK", "native");
      const two = await create("TWO", "pumpfun");
      state.confirmations.asked.length = 0;

      const before = await balance(state.main.address);
      expect(await run(sellAll())).toEqual(OK);
      expect(state.confirmations.asked.map(({ title }) => title)).toEqual([
        "Sell 2 tokens for SOL",
      ]);
      const lines = state.confirmations.asked[0]?.lines ?? [];
      const sales = lines.filter(([label]) => /^\d\. /.test(label));
      expect(sales).toHaveLength(3);
      expect(sales.find(([label]) => label.endsWith("STUCK"))?.[1]).toMatch(/^Left out: /);
      expect(sales.filter(([, text]) => text.includes("pump.fun bonding curve"))).toHaveLength(2);
      expect(line("Network fees")).toBeDefined();

      expect([await held(one), await held(two)]).toEqual([0n, 0n]);
      expect(await held(stuck)).toBe(1_000n * 10n ** 9n);
      expect(output("act", "failedTokens")).toMatchObject([{ symbol: "STUCK" }]);
      const received = BigInt((output("act", "received") as { raw: string }).raw);
      expect(received).toBeGreaterThan(900_000_000n);
      // All of it arrived, less the two network fees.
      const fees = received - ((await balance(state.main.address)) - before);
      expect(fees).toBeGreaterThanOrEqual(10_000n);
      expect(fees).toBeLessThan(10_020_000n);
      expect(logs().some((text) => /^Sold 2 of 3 for .*1 failed\.$/.test(text))).toBe(true);
      expect(state.runner.ctx.pipeline.store.list().slice(0, 2)).toMatchObject([
        { purpose: "swap", state: "confirmed" },
        { purpose: "swap", state: "confirmed" },
      ]);
    });

    it("sells nothing when declined, and runs unattended within a grant", async () => {
      const coin = await create("COIN", "pumpfun");
      const amount = await held(coin);
      state.confirmations.answer = "decline";
      expect((await run(sellAll())).message).toMatch(/Not approved/);
      expect(await held(coin)).toBe(amount);

      state.runner.ctx.limits.set("solana-fork", coin.address, { perTx: amount, perDay: amount });
      const budget = { symbol: "COIN", decimals: 6, perTx: amount, total: amount };
      const budgets = [
        { token: "native", symbol: "SOL", decimals: 9, perTx: 1n, total: 10_000_000n },
        { token: coin.address, ...budget },
      ];
      const { status, message } = await scheduled(sellAll({ percent: 50 }), {
        budgets,
        swaps: true,
      });
      expect({ status, message }).toEqual(OK);
      expect(await held(coin)).toBe(amount - amount / 2n);
    });
  },
);
