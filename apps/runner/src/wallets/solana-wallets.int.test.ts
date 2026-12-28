import { findSurfpool, startSurfpool, type SurfpoolInstance } from "@hilo/chain/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestRunner, type TestRunner } from "../testing/runner";

interface Created {
  readonly id: string;
  readonly family: string;
  readonly address: string;
}

describe.skipIf(findSurfpool() === undefined)("Solana wallets on a local Surfpool", () => {
  let surfpool: SurfpoolInstance;
  let runner: TestRunner;

  beforeAll(async () => {
    surfpool = await startSurfpool();
    runner = await startTestRunner({ HILO_SOLANA_FORK_RPC_URL: surfpool.rpcUrl });
    await runner.setUpVault();
  }, 90_000);

  afterAll(async () => {
    await runner.close();
    await surfpool.stop();
  });

  it("lists the Solana networks with their family", async () => {
    const { chains } = (await runner.call("GET", "/api/v1/chains")).json<{
      chains: { key: string; family: string }[];
    }>();
    expect(chains.filter((chain) => chain.family === "solana").map((chain) => chain.key)).toEqual([
      "solana-fork",
      "solana-devnet",
      "solana",
    ]);
  });

  it("funds a Solana wallet on the fork and shows its SOL balance", async () => {
    const wallet = (
      await runner.call("POST", "/api/v1/wallets", { label: "Main (Solana)", family: "solana" })
    ).json<Created>();
    await runner.call("POST", "/api/v1/wallets", { label: "Main" });
    const funded = await runner.call("POST", `/api/v1/wallets/${wallet.id}/fund-on-fork`);
    expect(funded.statusCode).toBe(200);
    expect(funded.json<{ balance: string }>().balance).toBe("10 SOL");
    const { balances } = (
      await runner.call("GET", "/api/v1/wallets/balances?chain=solana-fork")
    ).json<{ balances: { walletId: string; balance: { raw: string; decimals: number } }[] }>();
    // Only the Solana wallet: EVM wallets have no balance on a Solana network.
    expect(balances).toHaveLength(1);
    expect(balances[0]).toMatchObject({
      walletId: wallet.id,
      balance: { raw: "10000000000", decimals: 9 },
    });
  });
});
