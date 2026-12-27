// Milestone 7, phase B demo, on a local Surfpool fork of Solana mainnet: create a token and make its
// supply final, launch one on pump.fun with a first buy, graduate it and watch where it trades
// change, sell everything in one batch with a token nobody buys, and send two bundles from two
// wallets: one that lands and one that fails as a whole. Mainnet is only read from
// (SOLANA_MAINNET_RPC_URL, or Solana's public RPC); everything is sent to the fork.
import { startSurfpool } from "@hilo/chain/testing";
import { encodeValue, type TokenRef } from "@hilo/graph";
import { TEMPLATES } from "@hilo/nodes";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  SOL,
  amountValue,
  holdings,
  newWallet,
  say,
  script,
  setUpVault,
  start,
  startRunner,
  upstream,
  walletValue,
  type DemoWallet,
  type Runner,
} from "./demo-solana-runner";

/** On Run → Bundle → the transfers, one after another. */
function bundle(transfers: readonly Record<string, unknown>[]): object {
  const exec = (from: string, pin: string, to: string): object => ({
    id: `${from}-${to}`,
    from: { node: from, pin },
    to: { node: to, pin: "exec" },
  });
  return {
    schemaVersion: 1,
    id: "scr_bundle",
    name: "Bundle",
    settings: { chainDefault: "solana-fork" },
    nodes: [
      { id: "start", type: "trigger.onRun", position: { x: 0, y: 0 } },
      { id: "bundle", type: "action.bundle", position: { x: 200, y: 0 } },
      ...transfers.map((literals, i) => ({
        id: `pay${String(i)}`,
        type: "action.transfer",
        position: { x: 400 + 200 * i, y: 0 },
        literals,
      })),
    ],
    edges: [
      exec("start", "exec", "bundle"),
      ...transfers.map((_, i) =>
        i === 0
          ? exec("bundle", "transactions", "pay0")
          : exec(`pay${String(i - 1)}`, "exec", `pay${String(i)}`),
      ),
    ],
  };
}

say("▶ Forking Solana mainnet into a local Surfpool (read-only)…");
const surfpool = await startSurfpool({ forkUrl: upstream });
const dir = mkdtempSync(join(tmpdir(), "hilo-demo-"));
let open: Runner | undefined;
try {
  const runner = await startRunner(dir, surfpool.rpcUrl);
  open = runner;
  await setUpVault(runner);
  const main = await newWallet(runner, "Main");
  const savings = await newWallet(runner, "Savings");
  const friend = await newWallet(runner, "Friend");
  await runner.ctx.solana.fundOnFork(main.address, 200n);
  await runner.ctx.solana.fundOnFork(savings.address, 2n);
  say("  Main has 200 SOL on the fork, Savings 2, Friend none");

  const step = async (title: string, graph: object, expected = "succeeded"): Promise<void> => {
    say(`▶ ${title}`);
    await runner.finish(await start(runner, graph), expected);
  };
  const template = (id: string): object => {
    const found = TEMPLATES.find((each) => each.id === id);
    if (found === undefined) {
      throw new Error(`There is no template ${id}.`);
    }
    const ref = { family: "solana", ...main } as const;
    const graph = found.build({ main: ref, savings: ref }, `scr_${id}`);
    // Telegram is not part of the demo: the message goes to the console instead.
    const nodes = graph.nodes.map((node) =>
      node.type === "output.notify" ? { ...node, type: "output.log" } : node,
    );
    return { ...graph, nodes };
  };
  const from = walletValue(main);
  const tokenValue = (token: TokenRef): unknown =>
    encodeValue({ type: "token", value: token }).value;

  await step(
    "Create and Launch, the template: a token with a final supply",
    template("create-and-launch"),
  );
  const mine = runner.output("create", "token") as { address: string };
  await step(
    "Mint more of it: refused, its supply is final",
    script("Mint", "token.mintTo", {
      wallet: from,
      amount: amountValue("1", runner.output("create", "token") as TokenRef),
    }),
    "failed",
  );

  const launch = script("Launch", "token.create", {
    wallet: from,
    name: "Hilo Demo",
    symbol: "DEMO",
    firstBuy: amountValue("1", SOL),
  }) as { nodes: { id: string; config?: object }[] };
  for (const node of launch.nodes) {
    if (node.id === "act") {
      node.config = { provider: "pumpfun" };
    }
  }
  await step("Launch on pump.fun, with a first buy in the same transaction", launch);
  const demo = runner.output("act", "token") as TokenRef;
  const trade = (amount: string): object =>
    script("Buy", "action.buyToken", {
      wallet: from,
      token: tokenValue(demo),
      amount: amountValue(amount, SOL),
    });
  await step("Buy on its curve until it is sold out", trade("100"));
  await step(
    "Graduate it to its exchange",
    script("Graduate", "token.graduate", { wallet: from, token: tokenValue(demo) }),
  );
  await step("Buy again: the route is now PumpSwap", trade("0.5"));

  await step(
    "Sell All Holdings, the template: one approval, past the token nobody buys",
    template("sell-all-holdings"),
  );

  const pay = (payer: DemoWallet, sol: string): Record<string, unknown> => ({
    from: walletValue(payer),
    to: walletValue(friend),
    amount: amountValue(sol, SOL),
  });
  await step(
    "A bundle from two wallets: both transfers land in the same block",
    bundle([pay(main, "0.1"), pay(savings, "0.2")]),
  );
  await holdings(runner, "After it");
  await step(
    "A bundle whose last transfer cannot work: nothing happens at all",
    bundle([pay(main, "0.1"), pay(savings, "0.9"), pay(savings, "0.95")]),
    "failed",
  );
  await holdings(runner, "After it: the same balances");
  say(`  The first token: ${mine.address}`);
} finally {
  await open?.close();
  await surfpool.stop();
  rmSync(dir, { recursive: true, force: true });
}
