import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeChain } from "../testing/fake-chain";
import { startTestRunner, TEST_PASSWORD, type TestRunner } from "../testing/runner";
import { warningTimes } from "./policy-news";
import type { RuleView } from "./rule-service";

const T0 = Date.parse("2026-12-07T09:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe("when to warn that a rule expires (ADR-0028 §C4)", () => {
  it.each([
    [30 * DAY, [3 * DAY, DAY]],
    [7 * DAY, [DAY]],
    [DAY + HOUR, [DAY]],
    [DAY, [HOUR]],
    [3 * HOUR, [HOUR]],
    [3 * HOUR - 1, []],
  ])("a life of %i ms: %j ms before", (life, before) => {
    expect(warningTimes(T0, T0 + life)).toEqual(before.map((ms) => T0 + life - ms));
  });
});

describe("what the owner is told about rules", () => {
  let runner: TestRunner;
  let told: string[];

  const start = async (dir?: string): Promise<void> => {
    told = [];
    const notifier = {
      configured: true,
      send: (text: string) => {
        told.push(text);
        return Promise.resolve();
      },
    };
    runner = await startTestRunner({}, { chain: () => new FakeChain(), pollMs: 5, notifier }, dir);
  };

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: T0 });
    await start();
    await runner.setUpVault();
    await runner.call("POST", "/api/v1/wallets", { label: "Main" });
  });
  afterEach(async () => {
    vi.useRealTimers();
    await runner.close();
  });

  const create = async (name: string, days: number): Promise<RuleView> => {
    const answer = await runner.call("POST", "/api/v1/auto-signing/rules", {
      rule: {
        name,
        vault: "development",
        networks: ["anvil-base-fork"],
        wallets: "any",
        actions: "any",
        anyToken: true,
        caps: [],
        recipients: { any: true, ownWallets: false, addresses: [] },
        scripts: "any",
        overrideLimits: false,
        hours: days * 24,
      },
      password: TEST_PASSWORD,
    });
    expect(answer.statusCode, answer.body).toBe(200);
    return answer.json<RuleView>();
  };
  const at = (time: number): void => {
    vi.setSystemTime(time);
    runner.ctx.policyNews.tick();
  };

  it("warns once, a day before, and again only after a renewal", async () => {
    const { id } = await create("Pay", 7);
    at(T0 + 6 * DAY - 1);
    expect(told).toEqual([]);
    at(T0 + 6 * DAY);
    at(T0 + 6 * DAY + HOUR);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/^Hilo: The rule "Pay" expires in 24 hours \(.+\)\. Renew it/);
    await runner.call("POST", `/api/v1/auto-signing/rules/${id}/renew`, {
      hours: 168,
      password: TEST_PASSWORD,
    });
    at(T0 + 10 * DAY);
    expect(told).toHaveLength(1);
    at(T0 + 13 * DAY);
    expect(told).toHaveLength(2);
  });

  it("says that a rule expired", async () => {
    await create("Pay", 1);
    at(T0 + DAY);
    at(T0 + 2 * DAY);
    expect(told).toEqual(['Hilo: The rule "Pay" expired. Renew it in Settings to go on.']);
  });

  it("names everything a restart paused in one message, and catches up on a warning once", async () => {
    await create("Pay", 7);
    await create("Sweep", 7);
    await runner.close({ keep: true });
    vi.setSystemTime(T0 + 6 * DAY + HOUR);
    await start(runner.dir);
    runner.ctx.policyNews.start();
    expect(told).toHaveLength(3);
    expect(told[0]).toBe(
      'Hilo: The runner restarted. Paused until you resume them: The rule "Pay"; The rule "Sweep".',
    );
    expect(told[1]).toContain('The rule "Pay" expires in 23 hours');
    // Those already paused are not news at the next restart, and neither is a warning sent before.
    await runner.close({ keep: true });
    await start(runner.dir);
    runner.ctx.policyNews.start();
    expect(told).toEqual([]);
  });
});
