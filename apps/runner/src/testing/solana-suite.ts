import { startSurfpool, type SurfpoolInstance } from "@hilo/chain/testing";
import { GraphSchema, type SolanaAddress, type TokenRef } from "@hilo/graph";
import { afterAll, afterEach, beforeAll, beforeEach, expect } from "vitest";
import type { SolanaGrantScope } from "../schedules/grants";
import { answerConfirmations, watchRuns, type Confirmations } from "./onchain-harness";
import { TEST_PASSWORD, startTestRunner, type TestRunner } from "./runner";
import { SOL, solanaWallet, type SolanaScriptWallet } from "./solana-harness";

/** Whole scripts on a real Surfpool, through the runner. */
export function solanaSuite(forkUrl?: string) {
  const state = {} as {
    surfpool: SurfpoolInstance;
    runner: TestRunner;
    confirmations: Confirmations;
    main: SolanaScriptWallet;
    savings: SolanaScriptWallet;
  };
  let runs: ReturnType<typeof watchRuns>;

  beforeAll(async () => {
    state.surfpool = await startSurfpool(forkUrl === undefined ? {} : { forkUrl });
  }, 90_000);

  afterAll(async () => {
    await state.surfpool.stop();
  });

  beforeEach(async () => {
    const env = { HILO_SOLANA_FORK_RPC_URL: state.surfpool.rpcUrl };
    state.runner = await startTestRunner(env, { pollMs: 50 });
    state.confirmations = answerConfirmations(state.runner);
    runs = watchRuns(state.runner);
    await state.runner.setUpVault();
    state.main = solanaWallet(state.runner, "Main");
    state.savings = solanaWallet(state.runner, "Savings");
    await state.runner.ctx.solana.fundOnFork(state.main.address, 5n);
  });

  afterEach(async () => {
    await state.runner.close();
  });

  return {
    state,
    /** Runs a one-action script as its schedule would: with a grant, and the vault locked. */
    scheduled: async (graph: unknown, scope: Partial<SolanaGrantScope>) => {
      const { ctx } = state.runner;
      const grant = await ctx.grants.create(
        {
          family: "solana",
          scriptId: "scr",
          graphHash: "hash",
          walletId: state.main.id,
          walletIndex: ctx.wallets.getSolana(state.main.id).index,
          address: state.main.address,
          chainKey: "solana-fork",
          budgets: [],
          recipients: [],
          swaps: false,
          ...scope,
        },
        1,
        TEST_PASSWORD,
      );
      ctx.keystore.lock("inactivity");
      const id = ctx.runs.start(GraphSchema.parse(graph), "start", "fork", undefined, {
        grantId: grant.id,
        onFinished: () => undefined,
      });
      const result = await runs.finished(id);
      const [view] = ctx.grants.list();
      ctx.grants.end(grant.id, "The test is over.");
      return { ...result, spent: view?.budgets.map((budget) => BigInt(budget.spent)) ?? [] };
    },
    /** What the last finished step of block `nodeId` gave as output. */
    output: (nodeId: string, pin: string): unknown => {
      const done = runs.events.findLast(
        (event) => event.type === "node:success" && event.nodeId === nodeId,
      );
      return done?.type === "node:success" ? done.outputs[pin]?.value : undefined;
    },
    logs: (): string[] =>
      runs.events.flatMap((event) => (event.type === "log" ? [event.message] : [])),
    run: async (graph: unknown) => {
      const body = { graph, triggerId: "start", mode: "fork" };
      const started = await state.runner.call("POST", "/api/v1/runs", body);
      expect(started.statusCode, started.body).toBe(200);
      return runs.finished(started.json<{ runId: string }>().runId);
    },
    token: (mint: SolanaAddress) => state.runner.ctx.solana.tokenInfo("solana-fork", mint),
    balance: async (owner: SolanaAddress, token: TokenRef = SOL): Promise<bigint> => {
      if (token.family !== "solana") {
        throw new Error("not a Solana token");
      }
      return (await state.runner.ctx.solana.balanceOf(owner, token)).raw;
    },
    line: (name: string, dialog = 0): string | undefined =>
      state.confirmations.asked[dialog]?.lines.find(([key]) => key === name)?.[1],
  };
}
