import { describe, expect, it } from "vitest";
import { shortAmount } from "./short-amount";

describe("shortAmount", () => {
  it("keeps at most six decimals and drops trailing zeros", () => {
    expect(shortAmount("2.4502843117565624")).toBe("2.450284");
    expect(shortAmount("10.500000")).toBe("10.5");
    expect(shortAmount("3.0000001")).toBe("3");
    expect(shortAmount("7")).toBe("7");
  });
});
