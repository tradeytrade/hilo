import { findSurfpool } from "@hilo/chain/testing";
import { parseAmount, type SolanaAddress } from "@hilo/graph";
import { createSolanaRpc, signature } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { literal } from "../testing/onchain-harness";
import { SOL, solanaWallet, solanaWalletLiteral } from "../testing/solana-harness";
import { solanaSuite } from "../testing/solana-suite";

interface Block {
  readonly id: string;
  readonly type: string;
  readonly literals?: Record<string, unknown>;
  readonly config?: Record<string, unknown>;
}

/** On Run → Bundle, whose Transactions run `blocks` one after another, then a log of the outcome. */
function bundleOf(blocks: readonly Block[], config: Record<string, unknown> = {}): unknown {
  const exec = (from: string, pin: string, to: string) => ({
    id: `${from}-${pin}-${to}`,
    from: { node: from, pin },
    to: { node: to, pin: "exec" },
  });
  return {
    schemaVersion: 1,
    id: "scr_bundle",
    name: "Bundle",
    settings: { chainDefault: "solana-fork" },
    nodes: [
      { id: "start", type: "trigger.onRun" },
      { id: "bundle", type: "action.bundle", config },
      ...blocks,
      { id: "landed", type: "output.log", literals: { message: "It landed" } },
      { id: "lost", type: "output.log", literals: { message: "It did not land" } },
    ].map((node) => ({ position: { x: 0, y: 0 }, ...node })),
    edges: [
      exec("start", "exec", "bundle"),
      ...blocks.map(({ id }, i) =>
        i === 0 ? exec("bundle", "transactions", id) : exec(blocks[i - 1]?.id ?? "", "exec", id),
      ),
      exec("bundle", "completed", "landed"),
      exec("bundle", "failed", "lost"),
    ],
  };
}

describe.skipIf(findSurfpool() === undefined)("Bundle on a local Surfpool", () => {
  const { state, run, scheduled, balance, line, logs, output } = solanaSuite();

  const pay = (id: string, from: typeof state.main, to: typeof state.main, sol: string): Block => ({
    id,
    type: "action.transfer",
    literals: {
      from: solanaWalletLiteral(from),
      to: solanaWalletLiteral(to),
      amount: literal({ type: "amount", value: parseAmount(sol, SOL) }),
    },
  });
  const slotOf = async (id: string): Promise<bigint | undefined> => {
    const { hash } = output(id, "txHash") as { hash: string };
    const rpc = createSolanaRpc(state.surfpool.rpcUrl);
    const { value } = await rpc.getSignatureStatuses([signature(hash)]).send();
    return value[0]?.slot;
  };
  const rows = () => state.runner.ctx.pipeline.store.list();

  it("lands transactions of several wallets in the same block, with one approval", async () => {
    const { main, savings } = state;
    await state.runner.ctx.solana.fundOnFork(savings.address, 3n);
    const friend = solanaWallet(state.runner, "Friend");
    const script = bundleOf([pay("one", main, friend, "0.1"), pay("two", savings, friend, "0.2")]);
    expect(await run(script)).toEqual({ status: "succeeded", message: undefined });

    expect(state.confirmations.asked).toHaveLength(1);
    expect(state.confirmations.asked[0]?.title).toBe("Send a bundle of 2 transactions");
    expect(line("1. Main")).toContain("Send 0.1 SOL");
    expect(line("2. Savings")).toContain("Send 0.2 SOL");
    expect(await balance(friend.address)).toBe(300_000_000n);
    expect(rows().map((row) => row.state)).toEqual(["confirmed", "confirmed"]);
    const slot = await slotOf("one");
    expect(slot).toBeDefined();
    expect(await slotOf("two")).toBe(slot);
    // The tip left with the last transaction: 0.2 SOL, 0.001 SOL and the network fee.
    expect(await balance(savings.address)).toBeLessThanOrEqual(2_799_000_000n);
    expect(output("bundle", "count")).toBe(2);
    expect(logs().at(-1)).toBe("It landed");
  });

  it("takes every item of a loop into the same bundle", async () => {
    const friend = solanaWallet(state.runner, "Friend");
    const script = bundleOf([
      { id: "loop", type: "flow.repeat", literals: { count: 2 } },
      pay("pay", state.main, friend, "0.1"),
    ]) as { edges: { from: { node: string; pin: string } }[] };
    for (const edge of script.edges) {
      if (edge.from.node === "loop") {
        edge.from.pin = "each";
      }
    }
    expect(await run(script)).toEqual({ status: "succeeded", message: undefined });
    expect(state.confirmations.asked).toHaveLength(1);
    expect(await balance(friend.address)).toBe(200_000_000n);
    const meta = rows().map((row) => row.summary.meta);
    expect(meta.map((each) => each?.bundleAt).sort()).toEqual(["0", "1"]);
    expect(meta.every((each) => each?.bundle === "bundle")).toBe(true);
  });

  it("does nothing at all when one transaction cannot follow the other", async () => {
    const { main, savings } = state;
    const friend = solanaWallet(state.runner, "Friend");
    const before = await balance(main.address);
    // Each alone would do; main has 5 SOL, so both together cannot.
    const script = bundleOf([
      pay("one", main, savings, "0.5"),
      pay("two", main, friend, "2.4"),
      pay("three", main, friend, "2.4"),
    ]);
    const { status, message } = await run(script);
    expect(status).toBe("failed");
    expect(message).toMatch(/The bundle would fail: transaction 3/);
    expect(await balance(main.address)).toBe(before);
    expect(await balance(friend.address)).toBe(0n);
    expect(state.confirmations.asked).toEqual([]);
    expect(rows()).toEqual([]);
  });

  it("is refused as a whole by the network when the state changed at the last moment", async () => {
    const { main, savings } = state;
    const { solanaPipeline, solana } = state.runner.ctx;
    const friend = solanaWallet(state.runner, "Friend");
    await solana.fundOnFork(savings.address, 2n);
    // After everything was checked and signed, the second wallet is emptied.
    const call = solana.bundleCall.bind(solana);
    solana.bundleCall = async (key, method, params) => {
      if (method === "sendBundle") {
        await solana.fundOnFork(savings.address, 0n);
      }
      return call(key, method, params);
    };
    const before = await balance(main.address);
    const stages: string[] = [];
    solanaPipeline.observe((stage) => stages.push(stage));
    const script = bundleOf([pay("one", main, friend, "0.1"), pay("two", savings, friend, "0.2")]);
    expect(await run(script)).toEqual({ status: "succeeded", message: undefined });
    expect(stages).toContain("sign");
    expect(await balance(main.address)).toBe(before); // not even the first one's fee
    expect(await balance(friend.address)).toBe(0n);
    expect(rows().map((row) => row.state)).toEqual(["refused", "refused"]);
    expect(output("bundle", "reason")).toMatch(/refused/);
    expect(logs().at(-1)).toBe("It did not land");
  });

  it("creates a token and pays someone in the same bundle", async () => {
    const { main, savings } = state;
    const before = await balance(savings.address);
    const script = bundleOf([
      {
        id: "token",
        type: "token.create",
        literals: {
          wallet: solanaWalletLiteral(main),
          name: "Bundled",
          symbol: "BNDL",
        },
      },
      pay("pay", main, savings, "0.1"),
    ]);
    expect(await run(script)).toEqual({ status: "succeeded", message: undefined });
    const created = output("token", "token") as { address: SolanaAddress; symbol: string };
    expect(created.symbol).toBe("BNDL");
    expect(await state.runner.ctx.solana.accountExists("solana-fork", created.address)).toBe(true);
    expect((await balance(savings.address)) - before).toBe(100_000_000n);
    expect(await slotOf("pay")).toBeDefined();
  });

  it("is never sent by a schedule, which nobody is there to approve", async () => {
    const { main, savings } = state;
    const result = await scheduled(bundleOf([pay("one", main, savings, "0.1")]), {
      budgets: [
        {
          token: "native",
          symbol: "SOL",
          decimals: 9,
          perTx: 1_000_000_000n,
          total: 1_000_000_000n,
        },
      ],
      recipients: [savings.address],
    });
    expect(result.status).toBe("failed");
    expect(result.message).toMatch(/A schedule's grant does not cover a Bundle/);
    expect(rows()).toEqual([]);
  });
});
