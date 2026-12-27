import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startTestRunner, type TestRunner } from "../testing/runner";

describe("wallets", () => {
  let runner: TestRunner;
  let told: number;

  beforeEach(async () => {
    runner = await startTestRunner();
    await runner.setUpVault();
    told = 0;
    runner.ctx.hub.add({
      send: (data) => {
        told += (JSON.parse(data) as { type: string }).type === "wallets" ? 1 : 0;
      },
    });
  });

  afterEach(async () => {
    await runner.close();
  });

  it("tells every open editor about a new wallet, whoever created it", () => {
    const { id } = runner.ctx.wallets.create("New wallet", "solana");
    expect(told).toBe(1);
    runner.ctx.wallets.rename(id, "Savings");
    expect(told).toBe(2);
  });

  it("numbers a label that is taken, per family and within the length limit", () => {
    const { wallets } = runner.ctx;
    const label = (text: string, family: "evm" | "solana" = "solana") =>
      wallets.create(text, family).label;
    expect([label("New wallet"), label("New wallet"), label("New wallet")]).toEqual([
      "New wallet",
      "New wallet 2",
      "New wallet 3",
    ]);
    expect(label("New wallet", "evm")).toBe("New wallet");
    const long = "x".repeat(40);
    expect([label(long), label(long)]).toEqual([long, `${"x".repeat(38)} 2`]);
  });
});
