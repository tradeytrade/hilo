import { describe, expect, it } from "vitest";
import { scoreToken, type TokenFindings } from "./risk-score";

const clean: TokenFindings = {
  bought: true,
  sold: true,
  failure: undefined,
  buyTaxPct: 0.04,
  sellTaxPct: 0,
  poolNative: 50,
  coin: { symbol: "ETH", scale: 1 },
  owner: undefined,
  powers: [],
  upgradeable: false,
};

describe("scoreToken", () => {
  it("scores a clean token 0 with nothing to report, ignoring rounding noise in the taxes", () => {
    expect(scoreToken(clean)).toEqual({
      riskScore: 0,
      sellable: true,
      buyTaxPct: 0,
      sellTaxPct: 0,
      blocking: [],
      adminControls: [],
      warnings: [],
    });
  });

  it("blocks a honeypot, scores it 100 and says why", () => {
    const report = scoreToken({ ...clean, sold: false, failure: "selling is blocked" });
    expect(report).toMatchObject({ riskScore: 100, sellable: false });
    expect(report.blocking).toEqual([
      "selling it fails (selling is blocked), so money put in cannot come back out",
    ]);
  });

  it("blocks a token without a pool, and scores it 100", () => {
    const report = scoreToken({ ...clean, bought: false, sold: false, failure: "no pool" });
    expect(report).toMatchObject({ riskScore: 100, sellable: false });
    expect(report.blocking).toEqual(["it cannot be bought (no pool)"]);
  });

  it("blocks a pool that holds almost nothing, and only warns about a thin one", () => {
    expect(scoreToken({ ...clean, poolNative: 0.01 })).toMatchObject({
      riskScore: 50,
      blocking: ["its pool holds almost nothing (0.010 ETH), so any trade moves the price"],
      warnings: [],
    });
    expect(scoreToken({ ...clean, poolNative: 0.25 })).toMatchObject({
      riskScore: 25,
      blocking: [],
      warnings: ["its pool is thin (0.25 ETH), so prices move a lot"],
    });
  });

  it("lists an owner, owner powers and upgradeability as admin controls, never as blocking", () => {
    const report = scoreToken({
      ...clean,
      buyTaxPct: 10.04,
      sellTaxPct: 9.96,
      poolNative: 0.25,
      owner: "0xabc",
      powers: ["mint new tokens", "pause transfers", "block holders from selling"],
      upgradeable: true,
    });
    expect(report.buyTaxPct).toBe(10);
    expect(report.sellTaxPct).toBe(10);
    // 20 (tax) + 25 (thin) + 15 (proxy) + 5 (owner) + 30 (powers)
    expect(report.riskScore).toBe(95);
    // Taxes are numbers: the block judges them against its own limit.
    expect(report.blocking).toEqual([]);
    expect(report.adminControls).toEqual([
      "it is an upgradeable proxy: its code can be replaced at any time",
      "it has an owner (0xabc) who has not given up control",
      "its owner may be able to mint new tokens, pause transfers, block holders from selling",
    ]);
    expect(report.warnings).toEqual(["its pool is thin (0.25 ETH), so prices move a lot"]);
  });

  it("never goes above 100", () => {
    expect(
      scoreToken({
        ...clean,
        sold: false,
        buyTaxPct: 40,
        poolNative: 0.01,
        upgradeable: true,
        owner: "0x1",
        powers: ["a", "b", "c", "d"],
      }).riskScore,
    ).toBe(100);
  });

  it("measures a pool in the network's own coin", () => {
    const polygon = { ...clean, coin: { symbol: "POL", scale: 1_000 } };
    expect(scoreToken({ ...polygon, poolNative: 5_000 }).warnings).toEqual([]);
    expect(scoreToken({ ...polygon, poolNative: 500 }).warnings).toHaveLength(1);
    expect(scoreToken({ ...polygon, poolNative: 50 }).blocking).toEqual([
      "its pool holds almost nothing (50 POL), so any trade moves the price",
    ]);
  });
});
