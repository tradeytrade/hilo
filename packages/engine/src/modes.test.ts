import { describe, expect, it } from "vitest";
import { EXECUTION_MODES, modeRisk, spendsRealFunds, touchesChain } from "./modes";

describe("execution modes", () => {
  it("orders modes from safest to riskiest", () => {
    const risks = EXECUTION_MODES.map(modeRisk);
    expect(risks).toEqual([0, 1, 2, 3]);
    expect(modeRisk("simulation")).toBeLessThan(modeRisk("mainnet"));
  });

  it("only simulation stays off-chain", () => {
    expect(touchesChain("simulation")).toBe(false);
    expect(touchesChain("fork")).toBe(true);
    expect(touchesChain("testnet")).toBe(true);
    expect(touchesChain("mainnet")).toBe(true);
  });

  it("only mainnet spends real funds", () => {
    expect(EXECUTION_MODES.filter(spendsRealFunds)).toEqual(["mainnet"]);
  });
});
