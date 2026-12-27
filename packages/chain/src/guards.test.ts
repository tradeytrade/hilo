import { describe, expect, it } from "vitest";
import { DEFAULT_FORK_CHAIN_ID, assertSafeForkChainId, productionChainName } from "./fork-chain-id";
import { isMainnetEnabled } from "./mainnet-gate";

describe("mainnet gate", () => {
  it("is closed by default", () => {
    expect(isMainnetEnabled({})).toBe(false);
  });

  it.each(["false", "1", "yes", "TRUE", " true", "true "])("stays closed for %j", (value) => {
    expect(isMainnetEnabled({ HILO_ENABLE_MAINNET: value })).toBe(false);
  });

  it("opens only for the exact string true", () => {
    expect(isMainnetEnabled({ HILO_ENABLE_MAINNET: "true" })).toBe(true);
  });
});

describe("fork chain ID", () => {
  it("accepts the default local chain ID", () => {
    expect(() => {
      assertSafeForkChainId(DEFAULT_FORK_CHAIN_ID);
    }).not.toThrow();
  });

  it.each([1, 8453, 42161, 10])("rejects production chain ID %i", (id) => {
    expect(productionChainName(id)).toBeDefined();
    expect(() => {
      assertSafeForkChainId(id);
    }).toThrow(/production network/);
  });

  it("rejects non-positive and non-integer IDs", () => {
    expect(() => {
      assertSafeForkChainId(0);
    }).toThrow(/positive integer/);
    expect(() => {
      assertSafeForkChainId(1.5);
    }).toThrow(/positive integer/);
  });
});
