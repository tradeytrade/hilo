import type { RunEvent } from "@hilo/engine";
import { GraphSchema, type Graph } from "@hilo/graph";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeChain } from "../testing/fake-chain";
import { ETH, walletLiteral, type ScriptWallet } from "../testing/onchain-harness";
import { startTestRunner, TEST_PASSWORD, type TestRunner } from "../testing/runner";
import type { ScheduleView } from "./scheduler";

describe("On Balance Change, watched by the scheduler", () => {
  let runner: TestRunner;
  let main: ScriptWallet;
  let balance: bigint;
  let finished: RunEvent[];

  function script(): Graph {
    return GraphSchema.parse({
      schemaVersion: 1,
      id: "scr_watch",
      name: "Watch",
      settings: { chainDefault: "anvil-base-fork" },
      nodes: [
        {
          id: "watch",
          type: "trigger.onBalanceChange",
          position: { x: 0, y: 0 },
          config: { pollSeconds: 5 },
          literals: { wallet: walletLiteral(main) },
        },
        {
          id: "log",
          type: "output.log",
          position: { x: 200, y: 0 },
          literals: { message: "it moved" },
        },
      ],
      edges: [{ id: "e", from: { node: "watch", pin: "exec" }, to: { node: "log", pin: "exec" } }],
    });
  }

  beforeEach(async () => {
    const chain = new FakeChain();
    runner = await startTestRunner({}, { chain: () => chain, pollMs: 5 });
    await runner.setUpVault();
    main = (await runner.call("POST", "/api/v1/wallets", { label: "Main" })).json<ScriptWallet>();
    balance = 10n;
    vi.spyOn(runner.ctx.chains, "balanceOf").mockImplementation((_owner, token) =>
      Promise.resolve({ raw: balance, decimals: token.decimals, token }),
    );
    finished = [];
    runner.ctx.hub.add({
      send: (data) => {
        const message = JSON.parse(data) as { event?: RunEvent };
        if (message.event?.type === "run:finished") {
          finished.push(message.event);
        }
      },
    });
    await runner.call("PUT", "/api/v1/scripts/scr_watch", script());
  });

  afterEach(async () => {
    await runner.close();
  });

  async function only(): Promise<ScheduleView> {
    const [view] = (await runner.call("GET", "/api/v1/schedules")).json<{
      schedules: ScheduleView[];
    }>().schedules;
    if (view === undefined) {
      throw new Error("No schedule.");
    }
    return view;
  }

  it("runs when the balance changes, not on the first look, and not on its own change", async () => {
    const created = await runner.call("POST", "/api/v1/schedules", {
      scriptId: "scr_watch",
      triggerId: "watch",
      grant: {
        walletId: main.id,
        budgets: [{ token: "native", perTx: "0.01", total: "0.01" }],
        recipients: [],
        ownWallets: true,
        swaps: false,
        hours: 1,
      },
      password: TEST_PASSWORD,
      graph: script(),
    });
    expect(created.json()).toMatchObject({ kind: "balance", state: "active", next: [] });
    const { id } = await only();
    const poll = () => runner.ctx.scheduler.poll(id);

    // The baseline needs two equal reads.
    await poll();
    expect((await only()).watch).toMatchObject({ candidate: "10", pollSeconds: 5, token: ETH });
    expect((await only()).watch?.balance).toBeUndefined();
    await poll();
    expect((await only()).watch?.balance).toBe("10");
    await poll();
    expect(finished).toEqual([]);

    balance = 25n;
    await poll();
    await vi.waitFor(() => {
      expect(finished).toHaveLength(1);
    });
    expect(finished[0]).toMatchObject({ status: "succeeded" });
    // The run just finished: the next looks settle a new baseline, without firing. A stale read
    // (a lagging RPC node still showing the balance from before the run) is not taken as one.
    await vi.waitFor(async () => {
      expect((await only()).watch?.balance).toBeUndefined();
    });
    balance = 25n;
    await poll();
    balance = 3n;
    await poll();
    expect((await only()).watch?.balance).toBeUndefined();
    await poll();
    expect((await only()).watch?.balance).toBe("3");
    expect(finished).toHaveLength(1);

    // While paused, a change counts as missed.
    await runner.call("POST", `/api/v1/schedules/${id}/pause`);
    balance = 4n;
    await poll();
    expect((await only()).missed.count).toBe(1);
    expect(finished).toHaveLength(1);
  });

  it("runs at most six times an hour, however often the balance moves", async () => {
    await runner.call("POST", "/api/v1/schedules", {
      scriptId: "scr_watch",
      triggerId: "watch",
      grant: {
        walletId: main.id,
        budgets: [{ token: "native", perTx: "0.01", total: "0.01" }],
        recipients: [],
        ownWallets: true,
        swaps: false,
        hours: 1,
      },
      password: TEST_PASSWORD,
      graph: script(),
    });
    const { id } = await only();
    const settle = async (): Promise<void> => {
      await runner.ctx.scheduler.poll(id);
      await runner.ctx.scheduler.poll(id);
    };
    await settle();
    // Someone sends dust on every look.
    for (let i = 1; i <= 8; i += 1) {
      balance += 1n;
      await runner.ctx.scheduler.poll(id);
      await vi.waitFor(() => {
        expect(finished).toHaveLength(Math.min(i, 6));
      });
      await vi.waitFor(async () => {
        expect((await only()).lastRun?.status).not.toBe("running");
      });
      await settle();
    }
    expect(finished).toHaveLength(6);
    expect((await only()).missed.count).toBe(2);
  });

  it("needs the watched wallet to be set", async () => {
    const graph = script();
    const node = graph.nodes[0];
    if (node !== undefined) {
      graph.nodes[0] = { ...node, literals: {} };
    }
    await runner.call("PUT", "/api/v1/scripts/scr_watch", graph);
    const answer = await runner.call("POST", "/api/v1/schedules", {
      scriptId: "scr_watch",
      triggerId: "watch",
      grant: {
        walletId: main.id,
        budgets: [{ token: "native", perTx: "0.01", total: "0.01" }],
        recipients: [],
        ownWallets: true,
        swaps: false,
        hours: 1,
      },
      password: TEST_PASSWORD,
      graph,
    });
    expect(answer.json<{ error: string }>().error).toMatch(/Choose the wallet/);
  });
});
