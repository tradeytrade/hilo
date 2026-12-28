import { describe, expect, it } from "vitest";
import { DEFAULT_FORK_CHAIN_ID, assertSafeForkChainId, productionChainName } from "./fork-chain-id";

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
