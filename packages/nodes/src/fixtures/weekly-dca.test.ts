import { InMemoryJournal, runGraph, type RunEvent, type RunResult } from "@hilo/engine";
import { nativeToken, parseAmount, parseGraph, validateGraph } from "@hilo/graph";
import { describe, expect, it } from "vitest";
import { nodeRegistry } from "../registry";
import { DEMO_TEST, DEMO_USDC, createWeeklyDcaWorld, weeklyDca } from "./weekly-dca";

const ETH = nativeToken("base-sepolia");

function start(
  world = createWeeklyDcaWorld(),
  options: { signal?: AbortSignal; onEvent?: (event: RunEvent) => void } = {},
  journal = new InMemoryJournal(),
): { result: Promise<RunResult>; events: RunEvent[] } {
  const events: RunEvent[] = [];
  const result = runGraph({
    runId: "weekly",
    graph: weeklyDca,
    registry: nodeRegistry,
    triggerId: "schedule",
    mode: "simulation",
    host: world,
    journal,
    ...options,
    onEvent: (event) => {
      events.push(event);
      options.onEvent?.(event);
    },
  });
  return { result, events };
}

describe("Weekly investment (the mockup's script)", () => {
  it("is valid, without warnings, and survives a JSON round trip", () => {
    expect(validateGraph(weeklyDca, nodeRegistry)).toEqual([]);
    expect(parseGraph(JSON.parse(JSON.stringify(weeklyDca)))).toEqual({
      ok: true,
      graph: weeklyDca,
    });
  });

  it("buys 4 times, saves once and notifies", async () => {
    const world = createWeeklyDcaWorld();
    const began = world.clock.now();
    const { result, events } = start(world);
    expect((await result).status).toBe("succeeded");

    const order = events.flatMap((e) => (e.type === "node:start" ? [e.nodeId] : []));
    const round = ["check", "buy", "wait"];
    expect(order).toEqual([
      "schedule",
      "repeat",
      ...round,
      ...round,
      ...round,
      ...round,
      "transfer",
      "notify",
    ]);

    const [main, savings] = world.wallets;
    expect(world.balance(main!.address, DEMO_USDC)).toEqual(parseAmount("100", DEMO_USDC));
    expect(world.balance(main!.address, DEMO_TEST).raw).toBeGreaterThan(
      parseAmount("4800", DEMO_TEST).raw,
    );
    expect(world.balance(savings!.address, ETH)).toEqual(parseAmount("1.01", ETH));
    expect(world.notifications).toEqual(["Weekly investment done."]);
    expect(world.clock.now() - began).toBeGreaterThanOrEqual(4 * 30_000);
  });

  it("buys nothing when the token is a honeypot, and still saves", async () => {
    const world = createWeeklyDcaWorld();
    world.setSafety(DEMO_TEST, { sellable: false });
    expect((await start(world).result).status).toBe("succeeded");
    expect(world.balance(world.wallets[0]!.address, DEMO_USDC)).toEqual(
      parseAmount("120", DEMO_USDC),
    );
    expect(world.balance(world.wallets[1]!.address, ETH)).toEqual(parseAmount("1.01", ETH));
  });

  it("ends with the same balances when interrupted at any transaction and resumed", async () => {
    const reference = createWeeklyDcaWorld();
    await start(reference).result;
    const balances = (world: typeof reference): unknown =>
      world.wallets.map((w) =>
        [ETH, DEMO_USDC, DEMO_TEST].map((token) => world.balance(w.address, token).raw),
      );

    for (let crashAt = 1; crashAt <= reference.txCount; crashAt += 1) {
      const world = createWeeklyDcaWorld();
      const journal = new InMemoryJournal();
      const controller = new AbortController();
      let seen = 0;
      const first = await start(
        world,
        {
          signal: controller.signal,
          onEvent: (event) => {
            seen += event.type === "tx:submitted" ? 1 : 0;
            if (seen === crashAt) {
              controller.abort();
            }
          },
        },
        journal,
      ).result;
      expect(first.status).toBe("cancelled");
      expect((await start(world, {}, journal).result).status).toBe("succeeded");
      expect(world.txCount).toBe(reference.txCount);
      expect(balances(world)).toEqual(balances(reference));
    }
  });
});
