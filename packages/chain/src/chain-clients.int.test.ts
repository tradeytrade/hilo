import { nativeToken } from "@hilo/graph";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAINNET_OFF } from "./mainnet-gate";
import { ChainClients } from "./chain-clients";
import { startAnvil, type AnvilInstance } from "./testing";

const ACCOUNT = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const EMPTY = "0x00000000000000000000000000000000000000aa";

describe("chain clients against anvil", () => {
  let anvil: AnvilInstance;
  let wrongChain: AnvilInstance;

  beforeAll(async () => {
    [anvil, wrongChain] = await Promise.all([startAnvil(), startAnvil({ chainId: 84532 })]);
  });

  afterAll(async () => {
    await Promise.all([anvil.stop(), wrongChain.stop()]);
  });

  it("reads balances and funds wallets on the fork", async () => {
    const clients = new ChainClients({ HILO_FORK_RPC_URL: anvil.rpcUrl });
    const balance = await clients.balanceOf(ACCOUNT, nativeToken("anvil-base-fork"));
    expect(balance.raw).toBe(10_000n * 10n ** 18n);
    expect(await clients.fundOnFork("anvil-base-fork", EMPTY, "2.5")).toBe("2.5 ETH");
  });

  it("refuses an RPC that serves another chain", async () => {
    const clients = new ChainClients({ HILO_FORK_RPC_URL: wrongChain.rpcUrl });
    await expect(clients.client("anvil-base-fork")).rejects.toThrow(
      /serves chain 84532, not 31337\. Fix HILO_FORK_RPC_URL/,
    );
  });

  it("explains an RPC that is down", async () => {
    const clients = new ChainClients({ HILO_FORK_RPC_URL: "http://127.0.0.1:9" });
    await expect(clients.client("anvil-base-fork")).rejects.toThrow(
      "The Base fork is not running. Start it with `pnpm fork base`.",
    );
  });

  it("adds play money only on forks, in that network's coin", async () => {
    const polygon = await startAnvil({ chainId: 31340 });
    try {
      const clients = new ChainClients({ HILO_POLYGON_FORK_RPC_URL: polygon.rpcUrl });
      expect(await clients.fundOnFork("anvil-polygon-fork", EMPTY, "10000")).toBe("10000 POL");
      await expect(clients.fundOnFork("polygon-amoy", EMPTY, "1")).rejects.toThrow(
        "Polygon Amoy is a real network",
      );
    } finally {
      await polygon.stop();
    }
  });

  it("says when an address holds no token, and where it does", async () => {
    const clients = new ChainClients({ HILO_FORK_RPC_URL: anvil.rpcUrl });
    await expect(clients.tokenInfo("anvil-base-fork", EMPTY)).rejects.toThrow(
      `${EMPTY} is not a token on Base fork. Tokens have a different address on each network.`,
    );
    const arbitrumUsdc = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
    await expect(clients.tokenInfo("anvil-base-fork", arbitrumUsdc)).rejects.toThrow(
      "It is USDC on Arbitrum. On Base fork, USDC is 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913.",
    );
  });

  it("has no route to mainnet while it is off", async () => {
    const clients = new ChainClients({});
    await expect(clients.client("base")).rejects.toThrow(MAINNET_OFF);
    await expect(clients.balanceOf(ACCOUNT, nativeToken("base"))).rejects.toThrow(MAINNET_OFF);
  });
});
