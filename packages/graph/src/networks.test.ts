import { describe, expect, it } from "vitest";
import { KNOWN_CHAINS, requireChain } from "./chains";
import {
  NETWORKS,
  exchangeOn,
  networkOfChain,
  noExchangeMessage,
  requireVersion,
  scaledCoins,
  versionOf,
  type Network,
} from "./networks";
import { STABLECOINS, knownStablecoin } from "./stablecoins";

const all: readonly Network[] = NETWORKS;

describe("networks", () => {
  it("has every known chain in exactly one network, as the right version and family", () => {
    const listed = all.flatMap(({ family, fork, testnet, mainnet }) =>
      Object.entries({ fork, testnet, mainnet }).flatMap(([version, key]) =>
        key === undefined ? [] : [{ family, version, key }],
      ),
    );
    expect(listed.map(({ key }) => key).sort()).toEqual(KNOWN_CHAINS.map(({ key }) => key).sort());
    for (const { family, version, key } of listed) {
      expect(requireChain(key)).toMatchObject({ family, network: version });
    }
  });

  it("gives every EVM chain its own ID, so amounts of two networks can never mix", () => {
    const ids = KNOWN_CHAINS.flatMap((chain) => (chain.family === "evm" ? [chain.chainId] : []));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("uses one coin per network, except BNB Chain's test coin", () => {
    for (const { fork, testnet, mainnet } of all) {
      const symbols = [fork, testnet, mainnet].flatMap((key) =>
        key === undefined ? [] : [requireChain(key).nativeSymbol.replace(/^t/, "")],
      );
      expect(new Set(symbols).size).toBe(1);
    }
  });

  it("finds a network by any of its chains, and a chain by its version", () => {
    expect(networkOfChain("anvil-arbitrum-fork")?.name).toBe("Arbitrum");
    expect(networkOfChain(80002)?.key).toBe("polygon");
    expect(networkOfChain("nowhere")).toBeUndefined();
    expect(versionOf("optimism", "testnet")).toBe("op-sepolia");
    expect(versionOf("ethereum", "fork")).toBeUndefined();
    expect(() => requireVersion("ethereum", "fork")).toThrow(
      "Ethereum has no local fork in Hilo. Choose another mode or another network.",
    );
  });

  it("scales default amounts without floating-point dust", () => {
    expect(scaledCoins({ coinScale: 1 }, 0.001)).toBe("0.001");
    expect(scaledCoins({ coinScale: 1_000 }, 0.01)).toBe("10");
    expect(scaledCoins({ coinScale: 1_000 }, 0.0011)).toBe("1.1");
  });

  it("knows where there is no exchange, and says what to do", () => {
    expect(exchangeOn("polygon-amoy")).toBeUndefined();
    expect(exchangeOn("anvil-polygon-fork")).toBe("Uniswap V3");
    expect(exchangeOn("bnb-testnet")).toBe("PancakeSwap V3");
    expect(noExchangeMessage("polygon-amoy")).toBe(
      "Hilo has no exchange on Polygon Amoy. Use the Polygon fork to try swaps.",
    );
  });
});

describe("stablecoins", () => {
  it("are filed under their own chain", () => {
    for (const [key, token] of Object.entries(STABLECOINS)) {
      const chain = requireChain(key);
      expect(token.family === "solana" ? token.chain : token.chainId).toBe(
        chain.family === "solana" ? chain.key : chain.chainId,
      );
    }
  });

  it("are known by address, whatever its case", () => {
    expect(knownStablecoin("0x833589fcd6edb6e08f4c7c32d4f71b54bda02913")?.network).toBe("base");
    expect(knownStablecoin("0x1111111111111111111111111111111111111111")).toBeUndefined();
  });
});
