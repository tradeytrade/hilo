import { describe, expect, it } from "vitest";
import {
  addAmounts,
  amountOf,
  compareAmounts,
  divideAmount,
  formatAmount,
  formatUnits,
  isSameToken,
  multiplyAmount,
  numberToDecimal,
  parseAmount,
  subtractAmounts,
} from "./amount";
import { nativeToken } from "./chains";
import type { TokenRef } from "./values";

const ETH = nativeToken("base-sepolia");
const USDC: TokenRef = {
  chainId: 84532,
  address: "0x00000000000000000000000000000000000000Aa",
  symbol: "USDC",
  decimals: 6,
};

describe("parseAmount and formatAmount", () => {
  it.each([
    ["0.01", ETH, 10n ** 16n],
    ["5", USDC, 5_000_000n],
    ["1204.700000", USDC, 1_204_700_000n],
    ["0", USDC, 0n],
    [" 1.5 ", USDC, 1_500_000n],
    ["1.0000000000", USDC, 1_000_000n],
  ])("parses %j", (text, token, raw) => {
    expect(parseAmount(text, token).raw).toBe(raw);
  });

  it.each(["", "-1", "1e3", "1,5", ".5", "5.", "0x10", "NaN"])("rejects %j", (text) => {
    expect(() => parseAmount(text, USDC)).toThrow(/not a valid amount/);
  });

  it("rejects precision the token cannot hold instead of rounding", () => {
    expect(() => parseAmount("0.0000001", USDC)).toThrow(/at most 6/);
  });

  it("stays exact beyond 2^53", () => {
    const text = "123456789012345678901234567890.123456789012345678";
    expect(formatUnits(parseAmount(text, ETH).raw, 18)).toBe(text);
  });

  it("formats with symbol and no trailing zeros", () => {
    expect(formatAmount(amountOf(1_204_700_000n, USDC))).toBe("1204.7 USDC");
    expect(formatUnits(1n, 18)).toBe("0.000000000000000001");
    expect(formatUnits(42n, 0)).toBe("42");
  });

  it("rejects negative amounts", () => {
    expect(() => amountOf(-1n, USDC)).toThrow(/negative/);
  });
});

describe("amount arithmetic", () => {
  const five = parseAmount("5", USDC);
  const two = parseAmount("2", USDC);

  it("adds, subtracts and compares the same token", () => {
    expect(addAmounts(five, two).raw).toBe(7_000_000n);
    expect(subtractAmounts(five, two).raw).toBe(3_000_000n);
    expect(compareAmounts(five, two)).toBeGreaterThan(0);
    expect(compareAmounts(two, five)).toBeLessThan(0);
    expect(compareAmounts(five, five)).toBe(0);
  });

  it("refuses to mix tokens or go below zero", () => {
    expect(() => addAmounts(five, parseAmount("1", ETH))).toThrow(/same token/);
    expect(() => subtractAmounts(two, five)).toThrow(/negative/);
  });

  it("treats addresses as case-insensitive and chains as distinct", () => {
    const lower: TokenRef = { ...USDC, address: "0x00000000000000000000000000000000000000aa" };
    expect(isSameToken(USDC, lower)).toBe(true);
    expect(isSameToken(USDC, { ...USDC, chainId: 1 })).toBe(false);
  });

  it("scales exactly and rounds down", () => {
    expect(multiplyAmount(amountOf(10n, USDC), 0.1).raw).toBe(1n);
    expect(multiplyAmount(amountOf(9n, USDC), 0.3).raw).toBe(2n);
    expect(multiplyAmount(amountOf(10n ** 30n, USDC), 1e-7).raw).toBe(10n ** 23n);
    expect(multiplyAmount(amountOf(3n, USDC), 1e21).raw).toBe(3n * 10n ** 21n);
    expect(divideAmount(amountOf(10n, USDC), 3).raw).toBe(3n);
    expect(divideAmount(amountOf(1n, USDC), 0.1).raw).toBe(10n);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])("refuses to scale by %d", (factor) => {
    expect(() => multiplyAmount(five, factor)).toThrow(/non-negative/);
  });

  it("refuses to divide by zero", () => {
    expect(() => divideAmount(five, 0)).toThrow(/by zero/);
  });

  it("writes numbers as plain decimals", () => {
    expect(numberToDecimal(1e-7)).toBe("0.0000001");
    expect(numberToDecimal(0.1)).toBe("0.1");
    expect(numberToDecimal(1e21)).toBe("1000000000000000000000");
  });
});
