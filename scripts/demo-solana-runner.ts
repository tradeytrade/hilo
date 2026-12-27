// What the Solana demos share: a runner on throwaway data, and an "editor" that prints each
// confirmation and approves it.
import {
  encodeValue,
  formatAmount,
  nativeToken,
  parseAmount,
  type SolanaAddress,
  type TokenRef,
} from "@hilo/graph";
import { loadConfig } from "../apps/runner/src/config";
import { createContext } from "../apps/runner/src/create-context";
import { buildServer } from "../apps/runner/src/http/server";
import type { ConfirmationMessage } from "../apps/runner/src/tx/confirmations";
import type { SolanaTxChain } from "../apps/runner/src/tx/solana-tx-chain";

export const PASSWORD = "demo password, fork only";
export const SOL = nativeToken("solana-fork");
const configured = process.env.SOLANA_MAINNET_RPC_URL ?? "";
// An empty value (e.g. `SOLANA_MAINNET_RPC_URL=` in .env) means the default too.
export const upstream = configured === "" ? "https://api.mainnet-beta.solana.com" : configured;

export interface DemoWallet {
  readonly id: string;
  readonly label: string;
  readonly address: SolanaAddress;
}
interface Finished {
  readonly status: string;
  readonly message: string | undefined;
}

export function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

/** A runner on `dir`, and an "editor" that prints each confirmation and approves it. */
// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- see Runner below
export async function startRunner(dir: string, rpcUrl: string, chain?: SolanaTxChain) {
  const env = { HILO_DATA_DIR: dir, HILO_SOLANA_FORK_RPC_URL: rpcUrl };
  const options = chain === undefined ? {} : { solanaChain: chain };
  const ctx = createContext(loadConfig(env), env, undefined, options);
  const app = await buildServer(ctx);
  const session = ctx.auth.sessions.claim(ctx.auth.sessions.startCode()) ?? "";
  const done = new Map<string, Finished>();
  const waiting = new Map<string, (result: Finished) => void>();
  /** What each block gave as output, the last time it ran. */
  const outputs = new Map<string, Record<string, { value: unknown }>>();

  const call = async <T>(method: "GET" | "POST", url: string, body?: object): Promise<T> => {
    const response = await app.inject({
      method,
      url,
      headers: { host: "127.0.0.1:4317", authorization: `Bearer ${session}` },
      ...(body === undefined ? {} : { payload: body }),
    });
    if (response.statusCode >= 400) {
      throw new Error(`${method} ${url}: ${response.body}`);
    }
    return response.json<T>();
  };

  ctx.hub.add({
    send: (data) => {
      const message = JSON.parse(data) as
        | ConfirmationMessage
        | {
            type: "run";
            event: {
              type: string;
              runId: string;
              status?: string;
              error?: { message: string };
              message?: string;
              nodeId?: string;
              outputs?: Record<string, { value: unknown }>;
            };
          };
      if (message.type === "confirm") {
        const { request } = message;
        say(`  ┌ Confirm: ${request.title}`);
        for (const [label, value] of request.lines) {
          say(`  │ ${label.padEnd(22)} ${value}`);
        }
        say(
          request.stepUp === undefined
            ? "  └ Approved"
            : `  └ ${request.stepUp} Approved with the vault password`,
        );
        void call("POST", `/api/v1/confirmations/${request.id}`, {
          approve: true,
          digest: request.digest,
          password: PASSWORD,
        });
      } else if (message.type === "run" && message.event.type === "node:success") {
        outputs.set(message.event.nodeId ?? "", message.event.outputs ?? {});
      } else if (message.type === "run" && message.event.type === "log") {
        say(`  · ${message.event.message ?? ""}`);
      } else if (message.type === "run" && message.event.type === "run:finished") {
        const { runId, status = "?", error } = message.event;
        const result = { status, message: error?.message };
        done.set(runId, result);
        waiting.get(runId)?.(result);
      }
    },
  });

  return {
    ctx,
    call,
    output: (node: string, pin: string): unknown => outputs.get(node)?.[pin]?.value,
    /** Waits for a run, and stops the demo if it did not end as it should. */
    finish: async (runId: string, expected = "succeeded"): Promise<void> => {
      const result =
        done.get(runId) ??
        (await new Promise<Finished>((resolve) => {
          waiting.set(runId, resolve);
        }));
      say(`■ ${result.status}${result.message === undefined ? "" : `: ${result.message}`}`);
      if (result.status !== expected) {
        throw new Error("A step of the demo did not end as it should.");
      }
    },
    close: async (): Promise<void> => {
      await app.close();
      ctx.close();
    },
  };
}
export type Runner = Awaited<ReturnType<typeof startRunner>>;

export function script(name: string, type: string, literals: Record<string, unknown>): object {
  return {
    schemaVersion: 1,
    id: "scr_demo",
    name,
    settings: { chainDefault: "solana-fork" },
    nodes: [
      { id: "start", type: "trigger.onRun", position: { x: 0, y: 0 } },
      { id: "act", type, position: { x: 200, y: 0 }, literals },
    ],
    edges: [{ id: "e1", from: { node: "start", pin: "exec" }, to: { node: "act", pin: "exec" } }],
  };
}

export const walletValue = ({ id, label, address }: DemoWallet): unknown =>
  encodeValue({ type: "wallet", value: { family: "solana", id, label, address } }).value;
export const amountValue = (text: string, token: TokenRef): unknown =>
  encodeValue({ type: "amount", value: parseAmount(text, token) }).value;

export async function start(runner: Runner, graph: object): Promise<string> {
  const body = { graph, triggerId: "start", mode: "fork" };
  return (await runner.call<{ runId: string }>("POST", "/api/v1/runs", body)).runId;
}

export async function holdings(runner: Runner, title: string): Promise<void> {
  const { balances } = await runner.call<{ balances: { walletId: string }[] }>(
    "GET",
    "/api/v1/wallets/balances?chain=solana-fork",
  );
  say(`▶ ${title}`);
  for (const { walletId } of balances) {
    const wallet = runner.ctx.wallets.getSolana(walletId);
    const sol = await runner.ctx.solana.balanceOf(wallet.address, SOL);
    const tokens = await runner.ctx.solana.tokenBalances("solana-fork", wallet.address);
    say(`  ${wallet.label.padEnd(8)} ${[sol, ...tokens].map(formatAmount).join(", ")}`);
  }
}

/** A throwaway vault, with its backup check answered. */
export async function setUpVault(runner: Runner): Promise<void> {
  const created = await runner.call<{ words: string[]; status: { backupCheck: number[] } }>(
    "POST",
    "/api/v1/keystore/create",
    { password: PASSWORD },
  );
  await runner.call("POST", "/api/v1/keystore/verify", {
    answers: Object.fromEntries(
      created.status.backupCheck.map((position) => [String(position), created.words[position - 1]]),
    ),
  });
}

export function newWallet(runner: Runner, label: string): Promise<DemoWallet> {
  return runner.call("POST", "/api/v1/wallets", { label, family: "solana" });
}
