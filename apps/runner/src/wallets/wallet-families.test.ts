import { isBase58OfLength } from "@hilo/graph";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startTestRunner, type TestRunner } from "../testing/runner";

interface Created {
  readonly id: string;
  readonly family: string;
  readonly index: number;
  readonly address: string;
}

describe("wallets of both families", () => {
  let runner: TestRunner;

  beforeEach(async () => {
    // A closed port, so a Surfpool running on this machine does not change the result.
    runner = await startTestRunner({ HILO_SOLANA_FORK_RPC_URL: "http://127.0.0.1:1" });
    await runner.setUpVault();
  });

  afterEach(async () => {
    await runner.close();
  });

  const create = async (label: string, family?: string): Promise<Created> =>
    (
      await runner.call("POST", "/api/v1/wallets", {
        label,
        ...(family === undefined ? {} : { family }),
      })
    ).json<Created>();

  it("counts indexes per family, from the same seed", async () => {
    const evm = await create("Main");
    const sol = await create("Main (Solana)", "solana");
    const sol2 = await create("Second (Solana)", "solana");
    const evm2 = await create("Savings");
    expect([evm.family, evm.index, evm2.index]).toEqual(["evm", 0, 1]);
    expect([sol.family, sol.index, sol2.index]).toEqual(["solana", 0, 1]);
    expect(evm.address).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(isBase58OfLength(sol.address, 32)).toBe(true);
    expect(sol.address).toBe(runner.ctx.keystore.wallets().solana.address(0));
    const { wallets } = (await runner.call("GET", "/api/v1/wallets")).json<{
      wallets: Created[];
    }>();
    expect(wallets.map((wallet) => wallet.family)).toEqual(["evm", "evm", "solana", "solana"]);
  });

  it("refuses an unknown family, and funds a Solana wallet only on the Solana fork", async () => {
    const response = await runner.call("POST", "/api/v1/wallets", {
      label: "X",
      family: "bitcoin",
    });
    expect(response.statusCode).toBe(400);
    const sol = await create("Main (Solana)", "solana");
    const funded = await runner.call("POST", `/api/v1/wallets/${sol.id}/fund-on-fork`);
    expect(funded.statusCode).toBe(400);
    // No Surfpool in unit tests: the message says how to start one.
    expect(funded.json<{ error: string }>().error).toMatch(/pnpm start --solana/);
    const evm = await create("Main");
    expect(runner.ctx.wallets.getEvm(evm.id).family).toBe("evm");
    expect(() => runner.ctx.wallets.getEvm(sol.id)).toThrow(/is a Solana wallet/);
  });
});
