import { describe, expect, it } from "vitest";
import { PORTAL_ETH_MINT, USDT_MINT, decodePythPrice, pythAssetOf, pythFeedAccount } from "./pyth";
import { USDC_MINT, WRAPPED_SOL_MINT } from "./programs";
import { pythPriceUpdate as priceUpdate } from "../testing/pyth-account";

describe("Pyth", () => {
  it("derives the sponsored feed accounts read on mainnet and devnet on 2026-12-21", async () => {
    expect(await pythFeedAccount("SOL")).toBe("7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE");
    expect(await pythFeedAccount("USDC")).toBe("Dpw1EAVrSB1ibxiDQyTAW6Zip3J4Btk2x4SgApQCeFbX");
    expect(await pythFeedAccount("USDT")).toBe("HT2PLQBcG5EiCcNSaMHAjSgd9F98ecpATbk4Sk5oYuM");
    expect(await pythFeedAccount("ETH")).toBe("42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC");
  });

  it("knows which mints it prices", () => {
    expect(pythAssetOf("native")).toBe("SOL");
    expect(pythAssetOf(WRAPPED_SOL_MINT)).toBe("SOL");
    expect(pythAssetOf(USDC_MINT)).toBe("USDC");
    expect(pythAssetOf(USDT_MINT)).toBe("USDT");
    expect(pythAssetOf(PORTAL_ETH_MINT)).toBe("ETH");
    expect(pythAssetOf("GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv" as never)).toBeUndefined();
  });

  it("decodes a fully verified update for the feed asked", () => {
    expect(decodePythPrice(priceUpdate("SOL"), "SOL")).toEqual({
      price: 5_785_362_593n,
      exponent: -8,
      conf: 1_000_000n,
      publishTime: 1_798_000_000,
    });
  });

  it("refuses another feed, a partly verified update, another account and a bad price", () => {
    expect(decodePythPrice(priceUpdate("USDC"), "SOL")).toBeUndefined();
    expect(decodePythPrice(priceUpdate("SOL", { level: 0 }), "SOL")).toBeUndefined();
    const other = priceUpdate("SOL");
    other[0] = 0;
    expect(decodePythPrice(other, "SOL")).toBeUndefined();
    expect(decodePythPrice(priceUpdate("SOL", { price: 0n }), "SOL")).toBeUndefined();
    expect(decodePythPrice(new Uint8Array(20), "SOL")).toBeUndefined();
  });
});
