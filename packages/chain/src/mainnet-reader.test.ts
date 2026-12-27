import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { SolanaAddress } from "@hilo/graph";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MainnetReader, mainnetSource } from "./mainnet-reader";
import { MAINNET_GENESIS_HASH } from "./solana/solana-rpc-config";

const OWNER = "0x1000000000000000000000000000000000000001";
const SOL_OWNER = "5vftMkHL72JaJG6ExQfGAsT2uGVHpRR7oTNUPMs68Y2N" as SolanaAddress;

/** A JSON-RPC server whose answers depend on the path: `/limited` answers 429. */
function fakeRpc(answers: Record<string, unknown>): Server {
  return createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      if (request.url?.startsWith("/limited") === true) {
        response.writeHead(429).end("Too Many Requests");
        return;
      }
      const calls = [JSON.parse(body) as { id: number; method: string }].flat();
      const replies = calls.map(({ id, method }) => ({
        jsonrpc: "2.0",
        id,
        result: answers[method],
      }));
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(replies.length === 1 ? replies[0] : replies));
    });
  });
}

describe("MainnetReader", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = fakeRpc({
      eth_chainId: "0x2105",
      eth_getBalance: "0x5",
      getGenesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  afterAll(() => {
    server.close();
  });

  it("reads every mainnet from a setting with a public default, and nothing else", () => {
    expect(mainnetSource("base")).toMatchObject({ envVar: "BASE_RPC_URL" });
    expect(mainnetSource("ethereum")).toMatchObject({
      envVar: "ETHEREUM_RPC_URL",
      defaultUrl: "https://ethereum-rpc.publicnode.com",
    });
    expect(mainnetSource("solana")).toMatchObject({ envVar: "SOLANA_MAINNET_RPC_URL" });
    expect(mainnetSource("base-sepolia")).toBeUndefined();
    expect(mainnetSource("anvil-base-fork")).toBeUndefined();
  });

  it("reads a balance from an RPC that serves the right chain", async () => {
    const reader = new MainnetReader({ BASE_RPC_URL: `${base}/key-123` });
    expect(await reader.evmNative("base", OWNER)).toBe(5n);
  });

  it("refuses an RPC that serves another chain, without quoting its URL", async () => {
    const reader = new MainnetReader({ ARBITRUM_RPC_URL: `${base}/secret-key` });
    const error = await reader.evmNative("arbitrum", OWNER).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "ARBITRUM_RPC_URL serves chain 8453, not Arbitrum One (42161). Check it in .env.",
    );
    expect((error as Error).message).not.toContain("secret-key");
  });

  it("says when an RPC limits requests, and names the setting to change", async () => {
    const reader = new MainnetReader({ BASE_RPC_URL: `${base}/limited/secret-key` });
    const error = (await reader
      .evmNative("base", OWNER)
      .catch((caught: unknown) => caught)) as Error;
    expect(error.message).toMatch(
      /^The RPC for Base is limiting requests and failed while checking which network it serves\. Wait a minute, or set BASE_RPC_URL/,
    );
    expect(error.message).not.toContain("secret-key");
  });

  it("refuses a Solana RPC that is not mainnet", async () => {
    expect(MAINNET_GENESIS_HASH).toHaveLength(44);
    const reader = new MainnetReader({ SOLANA_MAINNET_RPC_URL: `${base}/devnet` });
    await expect(reader.solanaNative(SOL_OWNER)).rejects.toThrow(
      "SOLANA_MAINNET_RPC_URL does not serve Solana mainnet. Check it in .env.",
    );
  });

  it("has no method that could send or sign", () => {
    const methods = Object.getOwnPropertyNames(MainnetReader.prototype).filter(
      (name) => name !== "constructor",
    );
    expect(methods.sort()).toEqual([
      "evmDecimals",
      "evmNative",
      "evmToken",
      "solanaNative",
      "solanaTokenAccounts",
    ]);
  });
});
