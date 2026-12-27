import { findSurfpool, startSurfpool, type SurfpoolInstance } from "@hilo/chain/testing";
import { nativeToken, type SolanaAddress } from "@hilo/graph";
import { address, createNoopSigner } from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestRunner, type TestRunner } from "../testing/runner";
import type { ConfirmationMessage } from "./confirmations";
import type { SolanaWalletOfIntent, SolanaWriteIntent } from "./solana-pipeline";

const FRIEND = "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv" as SolanaAddress;
const SOL = 1_000_000_000n;

describe.skipIf(findSurfpool() === undefined)("the Solana pipeline on a local Surfpool", () => {
  let surfpool: SurfpoolInstance;
  let runner: TestRunner;
  let wallet: SolanaWalletOfIntent;

  beforeAll(async () => {
    surfpool = await startSurfpool();
    runner = await startTestRunner({ HILO_SOLANA_FORK_RPC_URL: surfpool.rpcUrl }, { pollMs: 100 });
    await runner.setUpVault();
    const row = runner.ctx.wallets.create("Main (Solana)", "solana");
    if (row.family !== "solana") {
      throw new Error("not a Solana wallet");
    }
    wallet = {
      id: row.id,
      index: row.index,
      address: row.address,
      label: row.label,
      vault: row.vault,
    };
    runner.ctx.hub.add({
      send: (data) => {
        const message = JSON.parse(data) as ConfirmationMessage | { type: string };
        if (message.type === "confirm") {
          const { request } = message as Extract<ConfirmationMessage, { type: "confirm" }>;
          void runner.ctx.broker.decide(request.id, { approve: true, digest: request.digest });
        }
      },
    });
  }, 90_000);

  afterAll(async () => {
    await runner.close();
    await surfpool.stop();
  });

  function transfer(lamports: bigint): SolanaWriteIntent {
    return {
      purpose: "transfer",
      chainKey: "solana-fork",
      wallet,
      to: FRIEND,
      instructions: [
        getTransferSolInstruction({
          source: createNoopSigner(address(wallet.address)),
          destination: address(FRIEND),
          amount: lamports,
        }),
      ],
      spends: [{ token: "native", amount: lamports }],
      title: "Send",
      lines: [],
      describe: ({ amount }) => `${amount.toString()} lamports`,
    };
  }

  const origin = { runId: "run", stepKey: "step", seq: 0, confirmations: 1 };
  const balance = async (owner: SolanaAddress): Promise<bigint> =>
    (await runner.ctx.solana.balanceOf(owner, nativeToken("solana-fork"))).raw;

  it("explains a wallet without SOL", async () => {
    await expect(runner.ctx.solanaPipeline.send(transfer(1n), origin)).rejects.toThrow(
      /no SOL on this network/,
    );
  });

  it("sends SOL, reports what changed, and never sends a resumed step twice", async () => {
    await runner.ctx.solana.fundOnFork(wallet.address, 2n);
    const { tx, changes } = await runner.ctx.solanaPipeline.send(transfer(SOL / 2n), origin);
    expect(tx.state).toBe("confirmed");
    expect(changes.sol).toBe(-SOL / 2n);
    expect(await balance(FRIEND)).toBe(SOL / 2n);
    expect(await balance(wallet.address)).toBe(2n * SOL - SOL / 2n - changes.fee);

    const again = await runner.ctx.solanaPipeline.send(transfer(SOL / 2n), origin);
    expect(again.tx.id).toBe(tx.id);
    // The bytes themselves are harmless to repeat: the network runs a signature once.
    await fetch(surfpool.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "sendTransaction",
        params: [tx.raw, { encoding: "base64", skipPreflight: true }],
      }),
    });
    expect(await balance(FRIEND)).toBe(SOL / 2n);
  });

  it("waits for a finalized block when asked for more confirmations", async () => {
    const { tx } = await runner.ctx.solanaPipeline.send(transfer(SOL / 10n), {
      ...origin,
      stepKey: "finalized",
      confirmations: 2,
    });
    expect(tx.state).toBe("confirmed");
  }, 60_000);
});
