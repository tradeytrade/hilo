import { KNOWN_CHAINS } from "@hilo/graph";
import { describe, expect, it } from "vitest";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { tokenProgramAddress, tokenProgramOf } from "./programs";
import {
  isSafeBlockhash,
  MAINNET_GENESIS_HASH,
  solanaExplorerUrl,
  solanaRpcConfig,
  supportedSolanaChains,
  SURFPOOL_BLOCKHASH_PREFIX,
} from "./solana-rpc-config";
import { shortMint } from "./solana-clients";

describe("Solana RPC config", () => {
  it("offers the fork, devnet and mainnet", () => {
    expect(supportedSolanaChains().map((config) => config.key)).toEqual([
      "solana-fork",
      "solana-devnet",
      "solana",
    ]);
    expect(KNOWN_CHAINS.some((chain) => chain.key === "solana")).toBe(true);
    expect(solanaRpcConfig("base-sepolia")).toBeUndefined();
  });

  it("proves the fork by Surfpool's own method and devnet by its genesis hash", () => {
    expect(solanaRpcConfig("solana-fork")?.identity).toEqual({ kind: "surfpool" });
    expect(solanaRpcConfig("solana-devnet")?.identity.kind).toBe("genesis");
    expect(solanaRpcConfig("solana")?.identity).toEqual({
      kind: "genesis",
      hash: MAINNET_GENESIS_HASH,
    });
  });

  it("allows Jupiter swaps on mainnet and its fork, not on devnet", () => {
    expect(solanaRpcConfig("solana")?.swaps).toBe(true);
    expect(solanaRpcConfig("solana-fork")?.swaps).toBe(true);
    expect(solanaRpcConfig("solana-devnet")?.swaps).toBe(false);
  });

  it("refuses a real blockhash on the fork, so a fork signature cannot replay on mainnet", () => {
    const fork = solanaRpcConfig("solana-fork");
    const devnet = solanaRpcConfig("solana-devnet");
    if (fork === undefined || devnet === undefined) {
      throw new Error("missing config");
    }
    const real = "4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn";
    const mainnet = solanaRpcConfig("solana");
    const surfpool = `${SURFPOOL_BLOCKHASH_PREFIX}xxxxxxxxxxxxxxxxxxxx1b758485`;
    expect(isSafeBlockhash(fork, surfpool)).toBe(true);
    // And a mainnet RPC that hands out Surfpool's is a fork in disguise.
    expect(mainnet !== undefined && isSafeBlockhash(mainnet, surfpool)).toBe(false);
    expect(mainnet !== undefined && isSafeBlockhash(mainnet, real)).toBe(true);
    expect(isSafeBlockhash(fork, real)).toBe(false);
    expect(isSafeBlockhash(devnet, real)).toBe(true);
  });

  it("links mainnet to the explorer without a cluster", () => {
    const mainnet = solanaRpcConfig("solana");
    expect(mainnet && solanaExplorerUrl(mainnet, "tx", "abc", "https://key@rpc.example")).toBe(
      "https://explorer.solana.com/tx/abc",
    );
  });

  it("links devnet to its explorer, and the fork to the explorer on the local RPC", () => {
    const fork = solanaRpcConfig("solana-fork");
    const devnet = solanaRpcConfig("solana-devnet");
    if (fork === undefined || devnet === undefined) {
      throw new Error("missing config");
    }
    expect(solanaExplorerUrl(devnet, "tx", "abc", "https://key@rpc.example")).toBe(
      "https://explorer.solana.com/tx/abc?cluster=devnet",
    );
    expect(solanaExplorerUrl(fork, "address", "xyz", "http://127.0.0.1:8899")).toBe(
      "https://explorer.solana.com/address/xyz?cluster=custom&customUrl=http%3A%2F%2F127.0.0.1%3A8899",
    );
  });
});

describe("token programs", () => {
  it("map both programs and nothing else", () => {
    expect(tokenProgramOf(TOKEN_PROGRAM_ADDRESS)).toBe("token");
    expect(tokenProgramOf(TOKEN_2022_PROGRAM_ADDRESS)).toBe("token-2022");
    expect(tokenProgramOf("11111111111111111111111111111111")).toBeUndefined();
    expect(tokenProgramAddress("token")).toBe(TOKEN_PROGRAM_ADDRESS);
    expect(tokenProgramAddress("token-2022")).toBe(TOKEN_2022_PROGRAM_ADDRESS);
  });

  it("shorten a mint without metadata to its ends", () => {
    expect(shortMint("5vftMkHL72JaJG6ExQfGAsT2uGVHpRR7oTNUPMs68Y2N")).toBe("5vft…8Y2N");
  });
});
