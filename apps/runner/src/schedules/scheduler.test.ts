import type { RunEvent } from "@hilo/engine";
import { GraphSchema, parseAmount, type Graph } from "@hilo/graph";
import Database from "better-sqlite3";
import { join } from "node:path";
import { parseEther } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DB_FILE } from "../db/database";
import { FakeChain } from "../testing/fake-chain";
import { ETH, literal, walletLiteral, type ScriptWallet } from "../testing/onchain-harness";
import {
  startTestRunner,
  TEST_MAINNET_PASSWORD,
  TEST_PASSWORD,
  type TestRunner,
} from "../testing/runner";
import { RESET_PHRASE } from "../wallets/vault-reset";
import type { ScheduleView } from "./scheduler";

const T0 = Date.parse("2026-12-07T09:00:30Z");
const MINUTE = 60_000;

describe("the scheduler", () => {
  let runner: TestRunner;
  let chain: FakeChain;
  let main: ScriptWallet;
  let savings: ScriptWallet;
  let finished: RunEvent[];
  let asked: number;
  let told: string[];

  function script(amount = "0.01"): Graph {
    return GraphSchema.parse({
      schemaVersion: 1,
      id: "scr_sweep",
      name: "Sweep",
      settings: { chainDefault: "anvil-base-fork" },
      nodes: [
        {
          id: "tick",
          type: "trigger.schedule",
          position: { x: 0, y: 0 },
          config: { cron: "* * * * *", timezone: "UTC" },
        },
        {
          id: "send",
          type: "action.transfer",
          position: { x: 200, y: 0 },
          literals: {
            from: walletLiteral(main),
            to: walletLiteral(savings),
            amount: literal({ type: "amount", value: parseAmount(amount, ETH) }),
          },
        },
      ],
      edges: [{ id: "e", from: { node: "tick", pin: "exec" }, to: { node: "send", pin: "exec" } }],
    });
  }

  const grant = {
    walletId: "",
    // Two transfers of 0.01 and their network fees.
    budgets: [{ token: "native", perTx: "0.01", total: "0.021" }],
    recipients: [],
    ownWallets: true,
    swaps: false,
    hours: 24,
  };

  async function schedules(): Promise<ScheduleView[]> {
    return (await runner.call("GET", "/api/v1/schedules")).json<{ schedules: ScheduleView[] }>()
      .schedules;
  }

  async function only(): Promise<ScheduleView> {
    const [schedule] = await schedules();
    if (schedule === undefined) {
      throw new Error("No schedule.");
    }
    return schedule;
  }

  /** Moves the clock and lets the scheduler look. */
  function at(time: number): void {
    vi.setSystemTime(time);
    runner.ctx.scheduler.tick();
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    chain = new FakeChain();
    told = [];
    runner = await startTestRunner(
      {},
      {
        chain: () => chain,
        pollMs: 5,
        notifier: {
          configured: true,
          send: (text) => {
            told.push(text);
            return Promise.resolve();
          },
        },
      },
    );
    await runner.setUpVault();
    const wallet = async (label: string) =>
      (await runner.call("POST", "/api/v1/wallets", { label })).json<ScriptWallet>();
    main = await wallet("Main");
    savings = await wallet("Savings");
    grant.walletId = main.id;
    finished = [];
    asked = 0;
    runner.ctx.hub.add({
      send: (data) => {
        const message = JSON.parse(data) as { type: string; event?: RunEvent };
        if (message.type === "confirm") {
          asked += 1;
        }
        if (message.event?.type === "run:finished") {
          finished.push(message.event);
        }
      },
    });
    await runner.call("PUT", "/api/v1/scripts/scr_sweep", script());
  });

  afterEach(async () => {
    vi.useRealTimers();
    await runner.close();
  });

  async function create(password = TEST_PASSWORD) {
    return runner.call("POST", "/api/v1/schedules", {
      scriptId: "scr_sweep",
      triggerId: "tick",
      grant,
      password,
      graph: script(),
    });
  }

  it("needs the vault password, a saved script and a Schedule block", async () => {
    expect((await create("wrong password")).statusCode).toBe(401);
    expect(await schedules()).toEqual([]);
    const other = await runner.call("POST", "/api/v1/schedules", {
      scriptId: "scr_sweep",
      triggerId: "send",
      grant,
      password: TEST_PASSWORD,
      graph: script(),
    });
    expect(other.json<{ error: string }>().error).toMatch(
      /Pick a Schedule or On Balance Change block/,
    );
    const missing = await runner.call("POST", "/api/v1/schedules", {
      scriptId: "nope",
      triggerId: "tick",
      grant,
      password: TEST_PASSWORD,
      graph: script(),
    });
    expect(missing.statusCode).toBe(404);
  });

  it("runs on time, signs inside the grant without asking, and stops at the budget", async () => {
    expect((await create()).statusCode).toBe(200);
    const created = await only();
    expect(created).toMatchObject({ state: "active", cron: "* * * * *", mode: "fork" });
    expect(created.next).toHaveLength(3);
    expect(created.grant?.budgets[0]).toMatchObject({ spent: "0" });
    // The vault may lock: the grant holds its own key.
    runner.ctx.keystore.lock("inactivity");

    at(T0 + MINUTE);
    await vi.waitFor(() => {
      expect(finished).toHaveLength(1);
    });
    expect(finished[0]).toMatchObject({ status: "succeeded" });
    expect(asked).toBe(0);
    expect(chain.sent).toHaveLength(1);
    await vi.waitFor(async () => {
      expect((await only()).lastRun).toMatchObject({ status: "succeeded" });
    });

    at(T0 + 2 * MINUTE);
    await vi.waitFor(() => {
      expect(finished).toHaveLength(2);
    });
    // The third would go over the grant's total of 0.021 ETH: refused, nothing signed.
    at(T0 + 3 * MINUTE);
    await vi.waitFor(() => {
      expect(finished).toHaveLength(3);
    });
    expect(finished[2]).toMatchObject({ status: "failed" });
    expect(chain.sent).toHaveLength(2);
    expect((await only()).lastRun?.message).toMatch(/budget .*is used up/);
    const spent = BigInt((await only()).grant?.budgets[0]?.spent ?? "0");
    expect(spent).toBeGreaterThan(parseEther("0.02"));
    expect(spent).toBeLessThanOrEqual(parseEther("0.021"));
  });

  it("pauses when the script changes, and counts the missed runs", async () => {
    await create();
    await runner.call("PUT", "/api/v1/scripts/scr_sweep", script("0.005"));
    at(T0 + MINUTE);
    const paused = await only();
    expect(paused).toMatchObject({ state: "paused", missed: { count: 1 } });
    expect(paused.pausedReason).toMatch(/script changed since it was granted/);
    expect(paused.grant).toBeUndefined();
    at(T0 + 3 * MINUTE);
    expect((await only()).missed.count).toBe(3);
    expect(chain.sent).toEqual([]);

    // The password approves the version the editor shows, so the old one is refused.
    const stale = await runner.call("POST", `/api/v1/schedules/${paused.id}/renew`, {
      password: TEST_PASSWORD,
      graph: script(),
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json<{ error: string }>().error).toMatch(/not the one you see/);
    // Granting again approves this version.
    const resumed = await runner.call("POST", `/api/v1/schedules/${paused.id}/renew`, {
      password: TEST_PASSWORD,
      graph: script("0.005"),
    });
    expect(resumed.json()).toMatchObject({ state: "active" });
    at(T0 + 4 * MINUTE);
    await vi.waitFor(() => {
      expect(finished).toHaveLength(1);
    });
  });

  it("ends the grant, and lets go of its key, whatever pauses the schedule (review R2)", async () => {
    await create();
    const grantId = (await only()).grant?.id ?? "";
    expect(runner.ctx.keystore.holdsGrant(grantId)).toBe(true);
    await runner.call("DELETE", "/api/v1/scripts/scr_sweep");
    at(T0 + MINUTE);
    expect((await only()).pausedReason).toMatch(/script was deleted/);
    expect(runner.ctx.keystore.holdsGrant(grantId)).toBe(false);
    expect(runner.ctx.grants.list()).toEqual([]);
  });

  it("refuses to grant while the kill switch is on (review R3)", async () => {
    await runner.call("POST", "/api/v1/kill-switch");
    const answer = await create();
    expect(answer.statusCode).toBe(409);
    expect(answer.json<{ error: string }>().error).toMatch(/kill switch is on/);
    expect(runner.ctx.grants.list()).toEqual([]);
  });

  it("grants one schedule when two requests race (review R4)", async () => {
    const answers = await Promise.all([create(), create()]);
    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
    expect(await schedules()).toHaveLength(1);
    expect(runner.ctx.grants.list()).toHaveLength(1);
  });

  it("pauses after three failed runs in a row, with two messages, not one a run (review R9)", async () => {
    // 0.02 is above the grant's 0.01 per transaction: every run fails, and nothing is signed.
    await runner.call("PUT", "/api/v1/scripts/scr_sweep", script("0.02"));
    expect(
      (
        await runner.call("POST", "/api/v1/schedules", {
          scriptId: "scr_sweep",
          triggerId: "tick",
          grant,
          password: TEST_PASSWORD,
          graph: script("0.02"),
        })
      ).statusCode,
    ).toBe(200);
    for (let minute = 1; minute <= 4; minute += 1) {
      at(T0 + minute * MINUTE);
      await vi.waitFor(() => {
        expect(finished).toHaveLength(Math.min(minute, 3));
      });
      await vi.waitFor(async () => {
        expect((await only()).lastRun?.status).not.toBe("running");
      });
    }
    const paused = await only();
    expect(paused.state).toBe("paused");
    expect(paused.pausedReason).toMatch(/last 3 runs failed/);
    expect(told).toHaveLength(2);
    expect(told[0]).toMatch(/failed/);
    expect(told[1]).toMatch(/is paused/);
    expect(chain.sent).toEqual([]);
  });

  it("moving a block keeps the grant", async () => {
    await create();
    const moved = script();
    const node = moved.nodes[1];
    if (node !== undefined) {
      moved.nodes[1] = { ...node, position: { x: 999, y: 999 } };
    }
    await runner.call("PUT", "/api/v1/scripts/scr_sweep", moved);
    at(T0 + MINUTE);
    expect((await only()).state).toBe("active");
  });

  it("pauses with the kill switch, a manual lock, and a restart", async () => {
    await create();
    await runner.call("POST", "/api/v1/kill-switch");
    expect((await only()).pausedReason).toMatch(/kill switch is on/);
    at(T0 + MINUTE);
    expect((await only()).missed.count).toBe(1);
    expect(
      (
        await runner.call("POST", `/api/v1/schedules/${(await only()).id}/renew`, {
          password: TEST_PASSWORD,
          graph: script(),
        })
      ).statusCode,
    ).toBe(409);
    await runner.call("POST", "/api/v1/kill-switch/reset", { password: TEST_PASSWORD });

    const id = (await only()).id;
    await runner.call("POST", `/api/v1/schedules/${id}/renew`, {
      password: TEST_PASSWORD,
      graph: script(),
    });
    await runner.call("POST", "/api/v1/keystore/lock");
    expect((await only()).pausedReason).toBe("The vault was locked by hand.");

    await runner.call("POST", "/api/v1/keystore/unlock", { password: TEST_PASSWORD });
    await runner.call("POST", `/api/v1/schedules/${id}/renew`, {
      password: TEST_PASSWORD,
      graph: script(),
    });
    await runner.close({ keep: true });
    vi.setSystemTime(T0 + 10 * MINUTE);
    runner = await startTestRunner({}, { chain: () => chain, pollMs: 5 }, runner.dir);
    expect((await only()).pausedReason).toMatch(/runner restarted/);
    runner.ctx.scheduler.tick();
    // The minutes it was off count as missed (9 since the last look at T0 + 1 min).
    expect((await only()).missed.count).toBe(1 + 9);
    expect(chain.sent).toEqual([]);
  });

  describe("while the password of a grant is being checked", () => {
    /** Does this once the password was right, just before the grant would start. */
    function meanwhile(stop: () => Promise<unknown>): void {
      const { keystore } = runner.ctx;
      const hold = keystore.holdForGrants.bind(keystore);
      vi.spyOn(keystore, "holdForGrants").mockImplementationOnce(async (...args) => {
        await hold(...args);
        await stop();
      });
    }
    const renew = (id: string) =>
      runner.call("POST", `/api/v1/schedules/${id}/renew`, {
        password: TEST_PASSWORD,
        graph: script(),
      });
    const pauseAll = () => runner.call("POST", "/api/v1/auto-signing/pause-all");

    it("pausing the schedule, or everything, wins over its renewal", async () => {
      await create();
      const { id } = await only();
      for (const stop of [() => runner.call("POST", `/api/v1/schedules/${id}/pause`), pauseAll]) {
        meanwhile(stop);
        expect((await renew(id)).statusCode).toBe(409);
        expect(await only()).toMatchObject({ state: "paused" });
        expect(runner.ctx.grants.list()).toEqual([]);
      }
      expect((await renew(id)).statusCode).toBe(200);
      expect((await only()).state).toBe("active");
    });

    it("deleting the schedule leaves no grant and no key behind", async () => {
      await create();
      const { id } = await only();
      const release = vi.spyOn(runner.ctx.keystore, "releaseGrant");
      meanwhile(() => runner.call("DELETE", `/api/v1/schedules/${id}`));
      expect((await renew(id)).statusCode).toBe(409);
      expect(await schedules()).toEqual([]);
      expect(runner.ctx.grants.list()).toEqual([]);
      const grantIds = release.mock.calls.map(([grantId]) => grantId);
      expect(grantIds.filter((grantId) => runner.ctx.keystore.holdsGrant(grantId))).toEqual([]);
    });

    it("pausing everything stops a schedule that is being made", async () => {
      meanwhile(pauseAll);
      expect((await create()).statusCode).toBe(409);
      expect(await schedules()).toEqual([]);
      expect(runner.ctx.grants.list()).toEqual([]);
    });
  });

  it("does not start a run while the previous one is still going", async () => {
    await create();
    chain.hideReceiptLookups = 1_000;
    at(T0 + MINUTE);
    at(T0 + 2 * MINUTE);
    expect((await only()).missed.count).toBe(1);
  });

  it("pauses and deletes without a password", async () => {
    await create();
    const id = (await only()).id;
    expect((await runner.call("POST", `/api/v1/schedules/${id}/pause`)).json()).toMatchObject({
      state: "paused",
      pausedReason: "Paused in the editor.",
      resumable: true,
    });
    expect(runner.ctx.grants.get((await only()).grantId ?? "")).toBeUndefined();
    await runner.call("DELETE", `/api/v1/schedules/${id}`);
    expect(await schedules()).toEqual([]);
    expect(runner.ctx.grants.list()).toEqual([]);
  });

  it("resumes after a restart with the same expiry and budget, and runs nothing late", async () => {
    await create();
    at(T0 + MINUTE);
    await vi.waitFor(async () => {
      expect((await only()).lastRun?.status).toBe("succeeded");
    });
    const before = await only();
    await runner.close({ keep: true });
    vi.setSystemTime(T0 + 10 * MINUTE);
    runner = await startTestRunner({}, { chain: () => chain, pollMs: 5 }, runner.dir);

    const paused = await only();
    expect(paused).toMatchObject({ state: "paused", resumable: true });
    expect(paused.grant?.budgets).toEqual(before.grant?.budgets);
    const resume = (ids: string[], password = TEST_PASSWORD) =>
      runner.call("POST", "/api/v1/auto-signing/resume", {
        vault: "development",
        schedules: ids,
        password,
      });
    expect((await resume([paused.id], "wrong password")).statusCode).toBe(401);
    expect((await resume([paused.id, "gone"])).statusCode).toBe(404);
    expect((await only()).state).toBe("paused");

    expect((await resume([paused.id])).statusCode).toBe(200);
    const after = await only();
    expect(after).toMatchObject({ state: "active", missed: { count: 9 } });
    expect(after.grant?.expiresAt).toBe(before.grant?.expiresAt);
    expect(after.grant?.budgets).toEqual(before.grant?.budgets);
    // The nine it missed are not made up for; the next one runs.
    runner.ctx.scheduler.tick();
    expect(chain.sent).toHaveLength(1);
    at(T0 + 11 * MINUTE);
    await vi.waitFor(() => {
      expect(chain.sent).toHaveLength(2);
    });
  });

  it("does not resume a schedule whose script changed, or whose grant expired", async () => {
    await create();
    const { id } = await only();
    const resume = async () =>
      (
        await runner.call("POST", "/api/v1/auto-signing/resume", {
          vault: "development",
          schedules: [id],
          password: TEST_PASSWORD,
        })
      ).statusCode;
    await runner.call("POST", `/api/v1/schedules/${id}/pause`);
    await runner.call("PUT", "/api/v1/scripts/scr_sweep", script("0.005"));
    expect((await only()).resumable).toBe(false);
    expect(await resume()).toBe(409);
    await runner.call("PUT", "/api/v1/scripts/scr_sweep", script());
    expect((await only()).resumable).toBe(true);
    vi.setSystemTime(T0 + 25 * 60 * MINUTE);
    expect((await only()).resumable).toBe(false);
    expect(await resume()).toBe(409);
  });

  it("tells once that the last run its grant covers is over", async () => {
    grant.hours = 1;
    await create();
    const { id } = await only();
    grant.hours = 24;
    at(T0 + 58 * MINUTE);
    await vi.waitFor(async () => {
      expect((await only()).lastRun?.status).toBe("succeeded");
    });
    const last = (): string[] => told.filter((text) => text.includes("for the last time"));
    expect(last()).toEqual([]);
    at(T0 + 59 * MINUTE + 30_000);
    await vi.waitFor(() => {
      expect(last()).toHaveLength(1);
    });
    expect(last()[0]).toContain('"Sweep" ran for the last time under this grant.');
    await runner.call("POST", `/api/v1/schedules/${id}/pause`);
    expect(last()).toHaveLength(1);
  });

  it("drops a grant left without its schedule by a crash", async () => {
    await create();
    await runner.close({ keep: true });
    const db = new Database(join(runner.dir, DB_FILE));
    db.prepare("DELETE FROM settings WHERE key = 'schedules'").run();
    db.close();
    runner = await startTestRunner({}, { chain: () => chain, pollMs: 5 }, runner.dir);
    expect(runner.ctx.grants.list()).toEqual([]);
  });
});

describe("schedules on mainnet (ADR-0028 §B6)", () => {
  /** Nothing is reached: the chain is a fake. */
  const ENV = { BASE_RPC_URL: "https://base.provider.example/v2/key" };
  let runner: TestRunner;
  let chain: FakeChain;
  let told: string[];
  let main: ScriptWallet;
  let savings: ScriptWallet;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
    chain = new FakeChain();
    told = [];
    const notifier = {
      configured: true,
      send: (text: string) => {
        told.push(text);
        return Promise.resolve();
      },
    };
    runner = await startTestRunner(ENV, { chain: () => chain, pollMs: 5, notifier });
    await runner.setUpVault();
    await runner.setUpMainnetVault();
    main = runner.ctx.wallets.create("Main", "evm", "mainnet") as ScriptWallet;
    savings = runner.ctx.wallets.create("Savings", "evm", "mainnet") as ScriptWallet;
    await runner.call("PUT", "/api/v1/scripts/scr_real", script());
  });

  afterEach(async () => {
    vi.useRealTimers();
    await runner.close();
  });

  const script = (): Graph =>
    GraphSchema.parse({
      schemaVersion: 1,
      id: "scr_real",
      name: "Real",
      settings: { chainDefault: "base" },
      nodes: [
        {
          id: "tick",
          type: "trigger.schedule",
          position: { x: 0, y: 0 },
          config: { cron: "* * * * *", timezone: "UTC" },
        },
        {
          id: "send",
          type: "action.transfer",
          position: { x: 200, y: 0 },
          literals: {
            from: walletLiteral(main),
            to: walletLiteral(savings),
            amount: literal({
              type: "amount",
              value: parseAmount("0.005", { ...ETH, chainId: 8453 }),
            }),
          },
        },
      ],
      edges: [{ id: "e", from: { node: "tick", pin: "exec" }, to: { node: "send", pin: "exec" } }],
    });

  const create = (
    change: { walletId?: string; perTx?: string; hours?: number; password?: string } = {},
  ) =>
    runner.call("POST", "/api/v1/schedules", {
      scriptId: "scr_real",
      triggerId: "tick",
      grant: {
        walletId: change.walletId ?? main.id,
        budgets: [{ token: "native", perTx: change.perTx ?? "0.01", total: "0.05" }],
        recipients: [],
        ownWallets: true,
        swaps: false,
        hours: change.hours ?? 12,
      },
      password: change.password ?? TEST_MAINNET_PASSWORD,
      graph: script(),
    });

  it("takes the mainnet password and wallets, and at most 30 days", async () => {
    expect((await create({ password: TEST_PASSWORD })).statusCode).toBe(401);
    const { id } = runner.ctx.wallets.create("Play", "evm", "development");
    const wrong = await create({ walletId: id });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.body).toContain("Choose one of your mainnet wallets");
    expect((await create({ hours: 721 })).statusCode).toBe(400);
    expect((await create({ hours: 720 })).statusCode).toBe(200);
  });

  it("refuses a budget above the limit when it is made, and names the limit", async () => {
    const answer = await create({ perTx: "0.02" });
    expect(answer.statusCode).toBe(400);
    expect(answer.body).toContain(
      "0.02 ETH per transaction is above your limit on Base, 0.01 ETH. Choose less, or raise the limit.",
    );
    await runner.call("PUT", "/api/v1/limits/preset", {
      preset: "none",
      password: TEST_MAINNET_PASSWORD,
    });
    expect((await create({ perTx: "0.02" })).statusCode).toBe(200);
  });

  it("signs above the amount that asks for the password, and reports what it sent", async () => {
    expect((await create()).statusCode).toBe(200);
    vi.setSystemTime(T0 + MINUTE);
    runner.ctx.scheduler.tick();
    await vi.waitFor(() => {
      expect(told).toHaveLength(1);
    });
    expect(chain.sent).toHaveLength(1);
    expect(told[0]).toMatch(/"Real" ran on schedule\.\nBase · MAINNET · .+: confirmed/);
  });

  it("stays when the development vault is reset", async () => {
    await create();
    await runner.ctx.vaultReset.reset(TEST_PASSWORD, RESET_PHRASE);
    expect(runner.ctx.scheduler.list()).toMatchObject([{ mode: "mainnet", state: "active" }]);
  });
});
