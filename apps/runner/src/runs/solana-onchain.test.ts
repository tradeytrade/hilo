import { describe, expect, it } from "vitest";
import { transferFeeOf } from "./solana-onchain";

describe("transferFeeOf", () => {
  it("rounds up and stops at the maximum, as the Token-2022 program does", () => {
    expect(transferFeeOf(100n, undefined)).toBe(0n);
    expect(transferFeeOf(1n, { basisPoints: 100, maximum: 50n })).toBe(1n);
    expect(transferFeeOf(1_000n, { basisPoints: 150, maximum: 50n })).toBe(15n);
    expect(transferFeeOf(1_000_000n, { basisPoints: 150, maximum: 50n })).toBe(50n);
  });
});
