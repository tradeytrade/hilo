// Milestone 7, phase A demo, on a local Surfpool fork of Solana mainnet: two wallets, a SOL
// transfer, a Jupiter buy of USDC, a USDC transfer that opens the recipient's token account, and a
// runner that crashes in the middle of a transfer and resumes it without paying twice. The demo
// answers each confirmation as you would in the editor, printing what it shows. Mainnet is only
// read from (SOLANA_MAINNET_RPC_URL, or Solana's public RPC); everything is sent to the fork.
import { SolanaClients, USDC_MINT } from "@hilo/chain";
import { startSurfpool } from "@hilo/chain/testing";
import { encodeValue } from "@hilo/graph";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KitSolanaTxChain, type SolanaTxChain } from "../apps/runner/src/tx/solana-tx-chain";
import {
  PASSWORD,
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

say("▶ Forking Solana mainnet into a local Surfpool (read-only)…");
const surfpool = await startSurfpool({ forkUrl: upstream });
const dir = mkdtempSync(join(tmpdir(), "hilo-demo-"));
let runner: Runner | undefined;
try {
  // The crash: the fourth transaction reaches the network, and the runner never hears back.
  let broadcasts = 0;
  let crash = (): void => undefined;
  const crashed = new Promise<void>((resolve) => {
    crash = resolve;
  });
  const real = new KitSolanaTxChain(
    new SolanaClients({ HILO_SOLANA_FORK_RPC_URL: surfpool.rpcUrl }),
  );
  const fragile = Object.assign(Object.create(real) as SolanaTxChain, {
    broadcast: async (key: string, wire: string): Promise<void> => {
      await real.broadcast(key, wire);
      broadcasts += 1;
      if (broadcasts === 4) {
        crash();
        await new Promise<void>(() => undefined);
      }
    },
  });

  const first = await startRunner(dir, surfpool.rpcUrl, fragile);
  runner = first;
  await setUpVault(first);
  const wallet = (label: string): Promise<DemoWallet> => newWallet(first, label);
  const main = await wallet("Main");
  const savings = await wallet("Savings");
  await first.ctx.solana.fundOnFork(main.address, 10n);
  say(`  Main    ${main.address}, funded with 10 SOL on the fork`);
  say(`  Savings ${savings.address}`);
  const from = walletValue(main);
  const to = walletValue(savings);

  const step = async (name: string, graph: object): Promise<void> => {
    say(`▶ ${name}`);
    await first.finish(await start(first, graph));
  };
  await step(
    "Send SOL",
    script("Send SOL", "action.transfer", { from, to, amount: amountValue("0.5", SOL) }),
  );
  const usdc = await first.ctx.solana.tokenInfo("solana-fork", USDC_MINT);
  await step(
    "Buy USDC through Jupiter",
    script("Buy USDC", "action.buyToken", {
      wallet: from,
      token: encodeValue({ type: "token", value: usdc }).value,
      amount: amountValue("0.5", SOL),
    }),
  );
  await step(
    "Send USDC to a wallet that never held any: its account is opened first",
    script("Send USDC", "action.transfer", { from, to, amount: amountValue("5", usdc) }),
  );
  await holdings(first, "Before the crash");

  say("▶ Send 1 SOL, and crash right after the network took it");
  const last = script("Send SOL", "action.transfer", { from, to, amount: amountValue("1", SOL) });
  const runId = await start(first, last);
  await crashed;
  await first.close();
  runner = undefined;
  say("  ✗ The runner stopped. A new one starts on the same data, with the vault locked");

  const second = await startRunner(dir, surfpool.rpcUrl);
  runner = second;
  await second.call("POST", "/api/v1/keystore/unlock", { password: PASSWORD });
  say("▶ Resume the run: nothing is asked and nothing is signed again");
  await second.call("POST", `/api/v1/runs/${runId}/resume`, {
    graph: last,
    triggerId: "start",
    mode: "fork",
  });
  await second.finish(runId);
  await holdings(second, "After it (1 SOL moved once)");

  const { transactions } = await second.call<{
    transactions: { title: string; state: string; hash: string }[];
  }>("GET", "/api/v1/transactions");
  say("▶ History (newest first)");
  for (const tx of transactions) {
    say(`  ${tx.state.padEnd(9)} ${tx.title.padEnd(26)} ${tx.hash.slice(0, 20)}…`);
  }
} finally {
  await runner?.close();
  await surfpool.stop();
  rmSync(dir, { recursive: true, force: true });
}
