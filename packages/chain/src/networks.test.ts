import { KNOWN_CHAINS, NETWORKS, STABLECOINS, exchangeOn, networkOfChain } from "@hilo/graph";
import { getAddress, isAddressEqual, serializeTransaction, type PublicClient } from "viem";
import { describe, expect, it } from "vitest";
import { maxDataFee, paidDataFee } from "./data-fee";
import { assertSafeForkChainId } from "./fork-chain-id";
import {
  chargesDataFee,
  evmForks,
  isPublicRpc,
  needsProvider,
  rpcConfig,
  supportedChains,
} from "./rpc-config";
import { V3_DEXES, contractsOf } from "./v3-dex/deployments";

describe("EVM networks (ADR-0024)", () => {
  it("knows every EVM network", () => {
    const expected = KNOWN_CHAINS.filter(({ family }) => family === "evm").map(({ key }) => key);
    expect(supportedChains().map(({ key }) => key)).toEqual(expected);
  });

  it("reads each mainnet from the variable its fork reads from, and writes only through a provider", () => {
    for (const { fork } of evmForks()) {
      const mainnet = rpcConfig(fork.network);
      expect(mainnet).toMatchObject({ network: "mainnet", envVar: fork.sourceEnvVar });
      expect(mainnet?.defaultUrl).toBe(fork.defaultSource);
    }
    const base = rpcConfig("base");
    const testnet = rpcConfig("base-sepolia");
    if (base === undefined || testnet === undefined) {
      throw new Error("missing config");
    }
    for (const missing of [undefined, ""]) {
      expect(needsProvider(base, missing)).toBe(
        "Add BASE_RPC_URL to .env to use Base on mainnet, then restart Hilo.",
      );
    }
    for (const unusable of [base.defaultUrl, "https://base-rpc.publicnode.com"]) {
      expect(needsProvider(base, unusable)).toMatch(/^BASE_RPC_URL is a public RPC/);
    }
    expect(needsProvider(base, "https://base.provider.example/v2/key")).toBeUndefined();
    expect(needsProvider(testnet, undefined)).toBeUndefined();
    for (const { network, defaultUrl } of supportedChains()) {
      expect(network !== "mainnet" || isPublicRpc(defaultUrl)).toBe(true);
    }
  });

  it("gives each fork its own safe chain ID, port and settings", () => {
    const forks = evmForks();
    expect(forks).toHaveLength(5);
    for (const { chainId, defaultUrl, fork, envVar } of forks) {
      expect(() => {
        assertSafeForkChainId(chainId);
      }).not.toThrow();
      expect(defaultUrl).toBe(`http://127.0.0.1:${String(fork.port)}`);
      expect(envVar).not.toBe(fork.sourceEnvVar);
      expect(NETWORKS.some(({ key }) => key === fork.network)).toBe(true);
    }
    for (const values of [
      forks.map(({ fork }) => fork.port),
      supportedChains().map(({ envVar, network }) =>
        network === "mainnet" ? `${envVar}!` : envVar,
      ),
      forks.map(({ fork }) => fork.sourceEnvVar),
    ]) {
      expect(new Set<string | number>(values).size).toBe(values.length);
    }
  });

  it("gives every public network an explorer, and every testnet a faucet", () => {
    for (const { network, explorer, faucet } of supportedChains()) {
      expect(explorer?.startsWith("https://") === true).toBe(network !== "fork");
      expect(faucet?.startsWith("https://") === true).toBe(network === "testnet");
    }
  });

  it("knows the exchange the editor promises, with a source for each address", () => {
    for (const { key } of supportedChains()) {
      const deployment = V3_DEXES[key];
      expect(deployment?.venue).toBe(exchangeOn(key));
      if (deployment !== undefined) {
        expect(deployment.source).toMatch(/^https:\/\//);
        expect(deployment.feeTiers).toHaveLength(4);
        for (const [, address] of contractsOf(deployment)) {
          expect(getAddress(address)).toBe(address);
        }
      }
    }
  });

  it("uses on a fork the contracts of its mainnet", () => {
    for (const { key } of evmForks()) {
      expect(V3_DEXES[key]).toBe(V3_DEXES[networkOfChain(key)?.mainnet ?? "sepolia"]);
    }
  });

  it("writes stablecoin addresses with a valid checksum", () => {
    for (const token of Object.values(STABLECOINS)) {
      if (token.family !== "solana" && token.address !== "native") {
        expect(getAddress(token.address)).toBe(token.address);
      }
    }
  });
});

describe("the OP Stack data fee", () => {
  const request = {
    chainId: 11155420,
    to: getAddress("0x1111111111111111111111111111111111111111"),
    data: "0xabcd",
    value: 5n,
    gas: 21_000n,
    maxFeePerGas: 10n,
    maxPriorityFeePerGas: 1n,
  } as const;

  it("is asked of the network's own oracle for this very transaction, with room to move", async () => {
    const asked: { address: `0x${string}`; args: readonly unknown[] }[] = [];
    const client = {
      readContract: (call: { address: `0x${string}`; args: readonly unknown[] }) => {
        asked.push(call);
        return Promise.resolve(1_000n);
      },
    } as unknown as PublicClient;
    expect(await maxDataFee("op-sepolia", client, request)).toBe(1_500n);
    expect(
      isAddressEqual(asked[0]?.address ?? "0x", "0x420000000000000000000000000000000000000F"),
    ).toBe(true);
    expect(asked[0]?.args).toEqual([
      serializeTransaction({ type: "eip1559", nonce: 0xffff, ...request }),
    ]);
  });

  it("is zero elsewhere, without a request", async () => {
    const never = {} as PublicClient;
    for (const { key } of supportedChains().filter(({ key }) => !chargesDataFee(key))) {
      expect(await maxDataFee(key, never, request)).toBe(0n);
    }
    expect(supportedChains().flatMap(({ key }) => (chargesDataFee(key) ? [key] : []))).toEqual([
      "base-sepolia",
      "op-sepolia",
      "base",
      "optimism",
    ]);
  });

  it("is read from the receipt, which holds hexadecimal text", () => {
    expect(paidDataFee({ l1Fee: "0x1f4" })).toBe(500n);
    expect(paidDataFee({ l1Fee: null })).toBe(0n);
    expect(paidDataFee({})).toBe(0n);
  });
});
