import { nativeToken } from "@hilo/graph";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ChainClients } from "./chain-clients";
import { ChainError } from "./errors";
import { SolanaClients } from "./solana/solana-clients";

const KEY = "sentinel-api-key-6f1d2c";
const OWNER = "0x7000000000000000000000000000000000000007";

/**
 * An RPC that proves the right chain ID, then fails every other call: with HTTP 429, or with
 * `error` for reads of a contract (which then has code).
 */
async function failingRpc(
  chainId: number,
  error?: { code: number; message: string },
): Promise<{ server: Server; url: string }> {
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    request.on("end", () => {
      const { id, method } = JSON.parse(body) as { id: number; method: string };
      if (method === "eth_chainId") {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ jsonrpc: "2.0", id, result: `0x${chainId.toString(16)}` }));
        return;
      }
      if (error !== undefined) {
        response.setHeader("content-type", "application/json");
        const answer = method === "eth_getCode" ? { result: "0x60" } : { error };
        response.end(JSON.stringify({ jsonrpc: "2.0", id, ...answer }));
        return;
      }
      response.statusCode = 429;
      response.end("rate limited");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${String(port)}/v2/${KEY}` };
}

describe("mainnet networks", () => {
  const provider = { BASE_RPC_URL: "https://base.provider.example/v2/key" };

  it("cannot be reached, not even to read, unless mainnet is on", async () => {
    // The variable older versions used is ignored: only the switch in Settings counts.
    for (const env of [provider, { ...provider, HILO_ENABLE_MAINNET: "true" }]) {
      await expect(new ChainClients(env).client("base")).rejects.toThrow(/^Mainnet is off/);
      expect(() => new SolanaClients(env).config("solana")).toThrow(/^Mainnet is off/);
    }
  });

  it("close at once when mainnet is turned off, even a connection already open", async () => {
    const rpc = await failingRpc(8453);
    let on = true;
    try {
      const chains = new ChainClients({ BASE_RPC_URL: rpc.url }, () => on);
      await expect(chains.client("base")).resolves.toBeDefined();
      on = false;
      await expect(chains.client("base")).rejects.toThrow(/^Mainnet is off/);
      await expect(chains.sender("base")).rejects.toThrow(/^Mainnet is off/);
    } finally {
      rpc.server.close();
    }
  });

  it("need a provider RPC to be written to", () => {
    const chains = new ChainClients(provider, () => true);
    expect(chains.writeProblem("base")).toBeUndefined();
    expect(chains.writeProblem("arbitrum")).toMatch(/needs ARBITRUM_RPC_URL in .env/);
    expect(chains.writeProblem("base-sepolia")).toBeUndefined();
    const solana = (url: string): string | undefined =>
      new SolanaClients({ SOLANA_MAINNET_RPC_URL: url }, () => true).writeProblem("solana");
    expect(solana("https://api.mainnet-beta.solana.com")).toMatch(/SOLANA_MAINNET_RPC_URL/);
    expect(solana("https://solana-rpc.publicnode.com")).toMatch(/SOLANA_MAINNET_RPC_URL/);
    expect(solana("https://mainnet.provider.example/?api-key=k")).toBeUndefined();
  });
});

describe("ChainClients", () => {
  let server: Server | undefined;

  afterEach(() => {
    server?.close();
  });

  it("never quotes the RPC URL, which may hold an API key, in its errors", async () => {
    const rpc = await failingRpc(84532);
    server = rpc.server;
    const chains = new ChainClients({ BASE_SEPOLIA_RPC_URL: rpc.url });
    const failure = await chains
      .balanceOf(OWNER, nativeToken("base-sepolia"))
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ChainError);
    expect((failure as Error).message).toBe(
      "The RPC for Base Sepolia is limiting requests and failed while reading a balance. Wait a minute, or set BASE_SEPOLIA_RPC_URL in .env to your own RPC.",
    );
    expect(JSON.stringify(failure)).not.toContain(KEY);
    expect(String((failure as Error).stack)).not.toContain(KEY);
  });

  it("says a fork's source limits requests, instead of blaming the token", async () => {
    // What anvil answers when its source refuses a read: an internal error, not a revert.
    const rpc = await failingRpc(31339, {
      code: -32603,
      message:
        "failed to get storage for 0x0b2C at 1: Max retries exceeded HTTP error 429 with body: {}",
    });
    server = rpc.server;
    const chains = new ChainClients({ HILO_OPTIMISM_FORK_RPC_URL: rpc.url });
    const failure = await chains
      .tokenInfo("anvil-optimism-fork", OWNER)
      .catch((error: unknown) => error);
    expect((failure as Error).message).toBe(
      "The RPC that Optimism fork copies from is limiting requests and failed while reading a token. Wait a minute, or set OPTIMISM_RPC_URL in .env to your own RPC and restart the fork.",
    );
  });

  it("refuses an RPC that serves another chain, without quoting its URL", async () => {
    const rpc = await failingRpc(8453);
    server = rpc.server;
    const chains = new ChainClients({ BASE_SEPOLIA_RPC_URL: rpc.url });
    const failure = await chains.client("base-sepolia").catch((error: unknown) => error);
    expect((failure as Error).message).toMatch(/serves chain 8453, not 84532/);
    expect((failure as Error).message).not.toContain(KEY);
  });
});
