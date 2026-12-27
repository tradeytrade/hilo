import {
  findChain,
  parseGraph,
  SolanaAddressSchema,
  vaultOfNetwork,
  type ChainInfo,
  type EvmChainInfo,
} from "@hilo/graph";
import type { FastifyInstance } from "fastify";
import {
  decodeFunctionData,
  erc20Abi,
  formatUnits,
  getAddress,
  isAddress,
  parseUnits,
  type Address,
} from "viem";
import { z } from "zod";
import { networkId, type LedgerNetwork } from "../../tx/ledger-network";
import { isMainnet, type Limit } from "../../tx/limits";
import { LIMIT_PRESETS } from "../../tx/mainnet-limits";
import type { TxRow } from "../../tx/tx-store";
import { RUNNER_MODES } from "../../runs/run-manager";
import type { RunnerContext } from "../context";
import { RequestError } from "../errors";
import { publishMainnet } from "./mainnet";

const Decision = z.object({
  approve: z.boolean(),
  digest: z.string().max(100).optional(),
  password: z.string().max(1_024).optional(),
});
const Address = z.string().refine((value) => isAddress(value), "must be an address");
const Revoke = z.object({
  walletId: z.string().min(1).max(100),
  chain: z.string().min(1).max(50),
  token: Address,
  spender: Address,
});
/** An amount in token units, e.g. "1.5". */
const Units = z.string().regex(/^\d{1,30}(\.\d{1,36})?$/, "must be an amount such as 1.5");
const LimitToken = z.union([z.literal("native"), Address, SolanaAddressSchema]);
const LimitChange = z.object({
  chain: z.string().min(1).max(50),
  token: LimitToken,
  perTx: Units,
  perDay: Units,
  /** Mainnet only: a fifth of the limit per transaction when left out. */
  passwordAbove: Units.optional(),
  password: z.string().min(1).max(1_024),
});
const PresetChange = z.object({
  preset: z.enum(LIMIT_PRESETS),
  password: z.string().min(1).max(1_024),
});
const LimitRemoval = z.object({
  chain: z.string().min(1).max(50),
  token: LimitToken,
  password: z.string().min(1).max(1_024),
});
const Resume = z.object({
  graph: z.unknown(),
  triggerId: z.string().min(1),
  mode: z.enum(RUNNER_MODES),
});

function view(ctx: RunnerContext, tx: TxRow): Record<string, unknown> {
  return {
    id: tx.id,
    runId: tx.runId,
    purpose: tx.purpose,
    chain: tx.chainKey,
    from: tx.from,
    to: tx.to,
    nonce: tx.family === "evm" ? tx.nonce : null,
    hash: tx.hash,
    state: tx.state,
    replaces: tx.replaces,
    title: tx.summary.title,
    lines: tx.summary.lines,
    explorer:
      (tx.family === "solana"
        ? ctx.solana.explorerTx(tx.chainKey, tx.hash)
        : ctx.chains.explorerTx(tx.chainKey, tx.hash)) ?? null,
    createdAt: tx.createdAt,
  };
}

function networkOf(key: string): ChainInfo {
  const chain = findChain(key);
  if (chain === undefined) {
    throw new RequestError(400, "Choose a network.");
  }
  return chain;
}

/** What limits are kept per: the chain ID, or the key of a Solana network. */
function ledgerOf(chain: ChainInfo): LedgerNetwork {
  return chain.family === "evm" ? chain.chainId : chain.key;
}

/** The token a limit is for, as the chain describes it. */
async function describeLimited(
  ctx: RunnerContext,
  chain: ChainInfo,
  token: string,
): Promise<{ readonly symbol: string; readonly decimals: number }> {
  if (token === "native") {
    return { symbol: chain.nativeSymbol, decimals: chain.nativeDecimals };
  }
  if (chain.family === "evm" && isAddress(token)) {
    return ctx.chains.tokenInfo(chain.key, getAddress(token));
  }
  const mint = SolanaAddressSchema.safeParse(token);
  if (chain.family === "solana" && mint.success) {
    return (await ctx.solana.describeToken(chain.key, mint.data)).token;
  }
  throw new RequestError(400, `${token} is not a token address of ${chain.name}.`);
}

/** Approvals exist on EVM networks only: Hilo's Solana swaps need none. */
function evmNetwork(key: string): EvmChainInfo {
  const chain = networkOf(key);
  if (chain.family !== "evm") {
    throw new RequestError(
      400,
      `${chain.name} is a Solana network: this works on EVM networks only.`,
    );
  }
  return chain;
}

/** Confirmations, the transaction history, Speed up / Cancel, approvals and limits. */
export function transactionRoutes(app: FastifyInstance, ctx: RunnerContext): void {
  const { broker, pipeline, solanaPipeline, limits, actions, hub } = ctx;

  /** Long work started by a click: its outcome reaches the editors as a notice. */
  const background = (chain: string, what: string, work: () => Promise<unknown>): void => {
    work().then(
      () => {
        hub.broadcast({ type: "notice", level: "info", message: `${what}: sent.`, chain });
      },
      (error: unknown) => {
        const message =
          error instanceof Error && error.name !== "Error" ? error.message : "it failed.";
        hub.broadcast({ type: "notice", level: "warn", message: `${what}: ${message}`, chain });
      },
    );
  };

  app.get("/api/v1/confirmations", () => ({ confirmations: broker.list() }));

  app.post<{ Params: { id: string } }>("/api/v1/confirmations/:id", async (request) => {
    await broker.decide(request.params.id, Decision.parse(request.body));
    return { ok: true };
  });

  app.get<{ Querystring: { runId?: string } }>("/api/v1/transactions", (request) => ({
    transactions: pipeline.store
      .list(request.query.runId === undefined ? {} : { runId: request.query.runId })
      .map((tx) => view(ctx, tx)),
  }));

  app.get<{ Params: { id: string } }>("/api/v1/transactions/:id/status", async (request) => {
    const tx = pipeline.store.get(request.params.id);
    if (tx === undefined) {
      throw new RequestError(404, "There is no such transaction.");
    }
    return { status: await (tx.family === "solana" ? solanaPipeline : pipeline).status(tx.id) };
  });

  for (const kind of ["speed-up", "cancel"] as const) {
    app.post<{ Params: { id: string } }>(
      `/api/v1/transactions/:id/${kind}`,
      async (request, reply) => {
        const tx = pipeline.store.get(request.params.id);
        if (tx === undefined) {
          throw new RequestError(404, "There is no such transaction.");
        }
        if (tx.family === "solana") {
          // No replacement on Solana (ADR-0022 §4): the same bytes again, or no more sends.
          if (kind === "cancel") {
            solanaPipeline.stop(tx.id);
          } else {
            await solanaPipeline.resend(tx.id);
          }
          // Nobody else may be waiting (e.g. after a restart): settle it here. How it ends reaches
          // the editors as a state change.
          solanaPipeline.settle(tx.id, { confirmations: 1 }).catch(() => undefined);
          return reply.status(202).send({ started: true });
        }
        background(tx.chainKey, kind === "cancel" ? "Cancel" : "Speed up", async () => {
          const replacement = await pipeline.replace(tx.id, kind);
          // Nobody else may be waiting (e.g. after a restart): settle it here.
          await pipeline.settle(pipeline.store.originalOf(replacement.id).id, { confirmations: 1 });
        });
        return reply.status(202).send({ started: true });
      },
    );
  }

  /** Allowances Hilo granted that are still above zero. */
  app.get<{ Querystring: { chain?: string } }>("/api/v1/approvals", async (request) => {
    const chain = evmNetwork(request.query.chain ?? "");
    const seen = new Map<
      string,
      { walletId: string; owner: Address; token: Address; spender: Address }
    >();
    for (const tx of pipeline.store.list({ limit: 1000 })) {
      if (
        tx.family !== "evm" ||
        tx.chainKey !== chain.key ||
        (tx.purpose !== "approve" && tx.purpose !== "revoke")
      ) {
        continue;
      }
      const { args } = decodeFunctionData({ abi: erc20Abi, data: tx.fields.data });
      const spender = getAddress(String(args[0]));
      const key = `${tx.from}:${tx.to}:${spender}`.toLowerCase();
      seen.set(key, { walletId: tx.walletId, owner: tx.from, token: tx.to, spender });
    }
    const approvals = await Promise.all(
      [...seen.values()].map(async (entry) => {
        const allowance = await ctx.chains.rpc(chain.key, "reading an allowance", (client) =>
          client.readContract({
            address: entry.token,
            abi: erc20Abi,
            functionName: "allowance",
            args: [entry.owner, entry.spender],
          }),
        );
        const token = await ctx.chains.tokenInfo(chain.key, entry.token);
        return {
          ...entry,
          symbol: token.symbol,
          decimals: token.decimals,
          allowance: allowance.toString(),
        };
      }),
    );
    return { approvals: approvals.filter((entry) => entry.allowance !== "0") };
  });

  app.post("/api/v1/approvals/revoke", async (request, reply) => {
    const body = Revoke.parse(request.body);
    const token = await ctx.chains.tokenInfo(body.chain, getAddress(body.token));
    background(body.chain, `Revoke ${token.symbol}`, () =>
      actions.revoke(body.chain, body.walletId, token, getAddress(body.spender)),
    );
    return reply.status(202).send({ started: true });
  });

  /** The limits of one network, in token units: the native coin first (default or set). */
  app.get<{ Querystring: { chain?: string } }>("/api/v1/limits", (request) => {
    const chain = networkOf(request.query.chain ?? "");
    const ledger = ledgerOf(chain);
    const prefix = `${networkId(ledger)}:`;
    const set = Object.entries(limits.all()).filter(([key]) => key.startsWith(prefix));
    // Undefined with "No limits" on mainnet.
    const native = limits.limitFor(ledger, "native");
    const wallets = ctx.wallets.inVault(vaultOfNetwork(chain.network));
    const show = (token: string, limit: Limit, isDefault: boolean) => {
      const decimals = token === "native" ? chain.nativeDecimals : (limit.decimals ?? 0);
      return {
        token,
        symbol: token === "native" ? chain.nativeSymbol : (limit.symbol ?? token),
        perTx: formatUnits(limit.perTx, decimals),
        perDay: formatUnits(limit.perDay, decimals),
        passwordAbove:
          limit.passwordAbove === undefined ? null : formatUnits(limit.passwordAbove, decimals),
        isDefault,
        // What each wallet spent in the last 24 hours, the wallets that spent anything.
        spent: wallets.flatMap((wallet) => {
          if (wallet.family !== chain.family) {
            return [];
          }
          const amount = limits.spentToday(wallet.address, ledger, token);
          return amount === 0n
            ? []
            : [{ walletId: wallet.id, label: wallet.label, amount: formatUnits(amount, decimals) }];
        }),
      };
    };
    return {
      limits: [
        ...(native === undefined
          ? []
          : [show("native", native, !set.some(([key]) => key === `${prefix}native`))]),
        ...set
          .filter(([key]) => key !== `${prefix}native`)
          .map(([key, limit]) => show(key.slice(prefix.length), limit, false)),
      ],
    };
  });

  // Changing a limit needs the vault password: a session alone cannot raise one (ADR-0019).
  app.put("/api/v1/limits", async (request) => {
    const body = LimitChange.parse(request.body);
    const chain = networkOf(body.chain);
    if (body.passwordAbove !== undefined && !isMainnet(ledgerOf(chain))) {
      throw new RequestError(400, "Only mainnet limits have an amount that needs the password.");
    }
    await ctx.vaults.forChain(chain.key).verifyPassword(body.password);
    const token = await describeLimited(ctx, chain, body.token);
    try {
      limits.set(ledgerOf(chain), body.token, {
        perTx: parseUnits(body.perTx, token.decimals),
        perDay: parseUnits(body.perDay, token.decimals),
        ...(body.passwordAbove === undefined
          ? {}
          : { passwordAbove: parseUnits(body.passwordAbove, token.decimals) }),
        ...(body.token === "native" ? {} : { symbol: token.symbol, decimals: token.decimals }),
      });
    } catch (error) {
      throw new RequestError(400, error instanceof Error ? error.message : "Invalid limit.");
    }
    return { ok: true };
  });

  /** Careful, Normal or No limits, for every mainnet at once. */
  app.put("/api/v1/limits/preset", async (request) => {
    const { preset, password } = PresetChange.parse(request.body);
    await ctx.vaults.of("mainnet").verifyPassword(password);
    limits.choose(preset);
    return publishMainnet(ctx);
  });

  // Removing one needs the password too: the native coin falls back to its default, which may be
  // higher than the limit removed.
  app.delete("/api/v1/limits", async (request) => {
    const body = LimitRemoval.parse(request.body);
    const chain = networkOf(body.chain);
    await ctx.vaults.forChain(chain.key).verifyPassword(body.password);
    if (!limits.remove(ledgerOf(chain), body.token)) {
      throw new RequestError(404, "There is no limit set for that token on this network.");
    }
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>("/api/v1/runs/:id/resume", (request) => {
    const body = Resume.parse(request.body);
    const parsed = parseGraph(body.graph);
    if (!parsed.ok) {
      throw new RequestError(
        400,
        `The script is not valid: ${parsed.errors.slice(0, 3).join("; ")}`,
      );
    }
    return { runId: ctx.runs.start(parsed.graph, body.triggerId, body.mode, request.params.id) };
  });
}
