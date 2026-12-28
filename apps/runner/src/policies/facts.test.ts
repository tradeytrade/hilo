import { V3_DEXES, buildSwap } from "@hilo/chain";
import type { Address } from "viem";
import { describe, expect, it } from "vitest";
import type { WriteIntent } from "../tx/pipeline";
import { evmFacts } from "./facts";

const OWN: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const OTHER: Address = "0x1212121212121212121212121212121212121212";
const deployment = V3_DEXES.base!;

describe("what a swap buys, read from its bytes", () => {
  const factsOf = (tokenIn: Address | "native", tokenOut: Address | "native") => {
    const call = buildSwap({
      deployment,
      tokenIn,
      tokenOut,
      fee: 500,
      amountIn: 5n,
      amountOutMinimum: 1n,
      recipient: OWN,
      deadline: 1n,
    });
    const intent: WriteIntent = {
      purpose: "swap",
      chainKey: "base",
      wallet: { id: "w1", index: 0, address: OWN, label: "Main", vault: "mainnet" },
      ...call,
      spends: [{ token: tokenIn, amount: 5n }],
      title: "Swap",
      lines: [],
      describe: () => "",
    };
    return evmFacts(intent, 1n, deployment.router, { id: "scr", hash: "v1" });
  };

  it.each<[string, Address | "native", Address | "native", string]>([
    ["a token for the coin", "native", USDC, USDC.toLowerCase()],
    ["a token for another", USDC, OTHER, OTHER.toLowerCase()],
    ["the coin, which arrives unwrapped", USDC, "native", "native"],
    [
      "the wrapped coin, which stays wrapped",
      USDC,
      deployment.wrappedNative,
      deployment.wrappedNative.toLowerCase(),
    ],
  ])("%s", (_name, from, to, buys) => {
    expect(factsOf(from, to)).toMatchObject({ undecoded: undefined, actions: ["swap"], buys });
  });
});
