import { ChainClients } from "@hilo/chain";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ViemTxChain } from "./tx-chain";

/** A node that serves chain 31337 and answers eth_sendRawTransaction the way it is told to. */
async function fakeNode(
  send: "refuse" | "known" | "http-error",
): Promise<{ server: Server; url: string }> {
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
      } else if (send === "http-error") {
        response.statusCode = 502;
        response.end("Bad gateway");
      } else if (send === "known") {
        reply({ error: { code: -32000, message: "already known" } });
      } else {
        reply({ error: { code: -32000, message: "nonce too low" } });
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

  async function chainWith(send: "refuse" | "known" | "http-error"): Promise<ViemTxChain> {
    const node = await fakeNode(send);
    server = node.server;
    return new ViemTxChain(new ChainClients({ HILO_FORK_RPC_URL: node.url }));
  }

  it("reports the node's refusal, with its reason and without the URL", async () => {
    const chain = await chainWith("refuse");
    const error = await chain.broadcast("anvil-base-fork", RAW).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(
      /^The network refused the transaction \(.*nonce too low.*\)\.$/,
    );
    expect((error as Error).message).not.toContain("127.0.0.1");
  });

  it("treats bytes the node already has as sent", async () => {
    const chain = await chainWith("known");
    await expect(chain.broadcast("anvil-base-fork", RAW)).resolves.toBeUndefined();
  });

  it("does not call a missing answer a refusal: the bytes may have arrived", async () => {
    const chain = await chainWith("http-error");
    await expect(chain.broadcast("anvil-base-fork", RAW)).rejects.toThrow(
      /^The network did not answer while sending the transaction\.$/,
    );
  });
});
