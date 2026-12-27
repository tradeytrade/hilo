import { createPublicClient, http } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startAnvil, type AnvilInstance } from "./testing";

describe("anvil toolchain (integration)", () => {
  let anvil: AnvilInstance;

  beforeAll(async () => {
    anvil = await startAnvil({ chainId: 31337 });
  });

  afterAll(async () => {
    await anvil.stop();
  });

  it("serves the requested chain ID over JSON-RPC via viem", async () => {
    const client = createPublicClient({ transport: http(anvil.rpcUrl) });
    expect(await client.getChainId()).toBe(31337);
    expect(await client.getBlockNumber()).toBe(0n);
  });
});
