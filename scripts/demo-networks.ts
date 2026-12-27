// Milestone 8 demo, part 1: buys each network's stablecoin with its own coin and sells half of it
// back, on local forks of Base, Arbitrum, Optimism, Polygon and BNB Chain, through real scripts, the
// pre-flight pipeline and the network's exchange. Each network gets its own runner and throwaway
// vault. Reads from `<NETWORK>_RPC_URL`, or the network's public RPC; nothing is sent to it.
// `pnpm demo:networks polygon bnb` runs only those.
import { evmForks, startFork, type AnvilInstance, type ForkConfig } from "@hilo/chain";
import {
  STABLECOINS,
  encodeValue,
  formatAmount,
  nativeToken,
  networkOfChain,
  parseAmount,
  scaledCoins,
  type EvmTokenRef,
} from "@hilo/graph";
import { existsSync } from "node:fs";
import {
  answerConfirmations,
  literal,
  oneActionScript,
  walletLiteral,
  watchRuns,
  type ScriptWallet,
} from "../apps/runner/src/testing/onchain-harness";
import { startTestRunner, type TestRunner } from "../apps/runner/src/testing/runner";
import { parseForkNames } from "./start/forks";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

/** One network's round trip. Returns what it printed, so networks can run at the same time. */
async function roundTrip(config: ForkConfig): Promise<{ ok: boolean; lines: string[] }> {
  const { key, name } = config;
  const network = networkOfChain(key);
  const stable = STABLECOINS[key] as EvmTokenRef | undefined;
  const lines: string[] = [`▶ ${name} (chain ${String(config.chainId)})`];
  if (network === undefined || stable === undefined) {
    throw new Error(`Hilo knows no stablecoin on ${name}.`);
  }
  const coin = nativeToken(config.chainId);
  let anvil: AnvilInstance | undefined;
  let runner: TestRunner | undefined;
  try {
    anvil = await startFork(config);
    runner = await startTestRunner({ [config.envVar]: anvil.rpcUrl }, { pollMs: 100 });
    const here = runner;
    const confirmations = answerConfirmations(here);
    const runs = watchRuns(here);
    await here.setUpVault();
    const main = (
      await here.call("POST", "/api/v1/wallets", { label: "Main" })
    ).json<ScriptWallet>();
    const funded = await here.call("POST", `/api/v1/wallets/${main.id}/fund-on-fork`, {
      chain: key,
    });
    lines.push(`  Main has ${funded.json<{ balance: string }>().balance} of play money`);

    const run = async (
      what: string,
      type: string,
      literals: Record<string, unknown>,
    ): Promise<boolean> => {
      confirmations.asked.length = 0;
      const started = await here.call("POST", "/api/v1/runs", {
        graph: oneActionScript(
          `scr_${type}`,
          type,
          { wallet: walletLiteral(main), ...literals },
          { slippagePct: 2 },
          key,
        ),
        triggerId: "start",
        mode: "fork",
      });
      const { status, message } = await runs.finished(started.json<{ runId: string }>().runId);
      const last = confirmations.asked.at(-1);
      const line = (label: string): string =>
        last?.lines.find(([given]) => given === label)?.[1] ?? "?";
      lines.push(
        `  ${status === "succeeded" ? "✓" : "✗"} ${what}: ${message ?? last?.title ?? status}`,
      );
      if (last !== undefined) {
        lines.push(
          `      route ${line("Route")} · network fee at most ${line("Network fee (at most)")}`,
        );
      }
      return status === "succeeded";
    };

    const bought = await run("Buy", "action.buyToken", {
      token: literal({ type: "token", value: stable }),
      amount: literal({ type: "amount", value: parseAmount(scaledCoins(network, 0.02), coin) }),
    });
    const held = await here.ctx.chains.balanceOf(main.address, stable);
    const sold = await run("Sell half", "action.sellToken", {
      amount: encodeValue({ type: "amount", value: { ...held, raw: held.raw / 2n } }).value,
    });
    const left = await here.ctx.chains.balanceOf(main.address, stable);
    lines.push(`  Main keeps ${formatAmount(left)}`);
    return { ok: bought && sold && left.raw > 0n, lines };
  } catch (error) {
    lines.push(`  ✗ ${error instanceof Error ? error.message : String(error)}`);
    return { ok: false, lines };
  } finally {
    await runner?.close();
    await anvil?.stop();
  }
}

const names = parseForkNames(process.argv.slice(2).filter((word) => word !== "--"));
const chosen = evmForks().filter(({ fork }) => names.length === 0 || names.includes(fork.network));
say(`Forking ${chosen.map(({ name }) => name.replace(/ fork$/, "")).join(", ")}…`);
const results = await Promise.all(
  chosen.map(async (config) => {
    const result = await roundTrip(config);
    say(`\n${result.lines.join("\n")}`);
    return result.ok;
  }),
);
const good = results.filter(Boolean).length;
say(
  `\n${good === results.length ? "✓" : "✗"} ${String(good)} of ${String(results.length)} networks bought and sold.`,
);
process.exitCode = good === results.length && good > 0 ? 0 : 1;
