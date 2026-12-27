import { nativeToken } from "@hilo/graph";
import { describe, expect, it } from "vitest";
import { tokenLabel } from "./token-label";

describe("tokenLabel", () => {
  it("names the network, not the version a script keeps its tokens on", () => {
    expect(tokenLabel(nativeToken("anvil-base-fork"))).toBe("ETH · Base");
    expect(tokenLabel(nativeToken("solana-fork"))).toBe("SOL · Solana");
  });

  it("names the version when the token is only on that one", () => {
    expect(tokenLabel(nativeToken("base-sepolia"))).toBe("ETH · Base Sepolia");
  });
});
