import { ChainClients, ChainError } from "@hilo/chain";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RefusedError, ViemTxChain } from "./tx-chain";

type Answer =
  "bad gateway" | { readonly message: string; readonly code?: number; readonly status?: number };

/**
 * A node that serves chain 31337, has a new block each time it is asked, and answers
 * eth_sendRawTransaction the way it is told to.
 */
async function fakeNode(send: Answer): Promise<{ server: Server; url: string }> {
  let blocks = 0;
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      const { id, method } = JSON.parse(body) as { id: number; method: string };
      const reply = (payload: Record<string, unknown>): void => {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ jsonrpc: "2.0", id, ...payload }));
      };
      if (method === "eth_chainId") {
        reply({ result: "0x7a69" });
      } else if (method === "eth_blockNumber") {
        reply({ result: `0x${(blocks += 1).toString(16)}` });
      } else if (send === "bad gateway") {
        response.statusCode = 502;
        response.end("Bad gateway");
      } else {
        response.statusCode = send.status ?? 200;
        reply({ error: { code: send.code ?? -32000, message: send.message } });
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { server, url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}` };
}

describe("sending raw transactions", () => {
  let server: Server | undefined;

  afterEach(() => {
    server?.close();
  });

  const RAW =
    "0x02f86c827a6980843b9aca00850165a0bc0082520894000000000000000000000000000000000000dead8080c080a0aa";

  async function chainWith(send: Answer): Promise<ViemTxChain> {
    const node = await fakeNode(send);
    server = node.server;
    return new ViemTxChain(new ChainClients({ HILO_FORK_RPC_URL: node.url }));
  }

  it.each([
    "insufficient funds for gas * price + value",
    "replacement transaction underpriced",
    "intrinsic gas too low",
    "max fee per gas less than block base fee: address 0x0, maxFeePerGas: 1, baseFee: 2",
    "exceeds block gas limit",
  ])("reports the node's refusal, with its reason and without the URL: %s", async (message) => {
    const chain = await chainWith({ message });
    const error = await chain.broadcast("anvil-base-fork", RAW).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(RefusedError);
    expect((error as Error).message).toBe(`The network refused the transaction (${message}).`);
    expect((error as Error).message).not.toContain("127.0.0.1");
  });

  it("asks for the newest block every time, whatever the computer's clock does", async () => {
    const chain = await chainWith("bad gateway");
    const first = await chain.blockNumber("anvil-base-fork");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 60_000 });
    try {
      expect(await chain.blockNumber("anvil-base-fork")).toBeGreaterThan(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats bytes the node already has as sent", async () => {
    const chain = await chainWith({ message: "already known" });
    await expect(chain.broadcast("anvil-base-fork", RAW)).resolves.toBeUndefined();
  });

  // Taken for a refusal, any of these could end in a second transaction beside the first.
  it.each<Answer>([
    "bad gateway",
    { message: "upstream timed out", status: 504 },
    { message: "context deadline exceeded" },
    { message: "Internal error", code: -32603 },
    { message: "txpool is full" },
    { message: "nonce too low" },
    { message: "daily request limit exceeded", code: -32005 },
  ])("does not call an unclear answer a refusal: the bytes may have arrived (%o)", async (send) => {
    const chain = await chainWith(send);
    const error = await chain.broadcast("anvil-base-fork", RAW).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ChainError);
    expect(error).not.toBeInstanceOf(RefusedError);
    expect((error as Error).message).toMatch(/^The network did not confirm that it took/);
  });
});
