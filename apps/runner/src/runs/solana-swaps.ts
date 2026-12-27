import {
  WRAPPED_SOL_MINT,
  associatedTokenAddress,
  type MintInfo,
  type SolanaClients,
} from "@hilo/chain";
import {
  HiloError,
  shareOf,
  type Sale,
  type SaleOutcome,
  type SellBatchRequest,
  type StepHandle,
  type SwapRequest,
  type SwapResult,
  type Price,
} from "@hilo/engine";
import type { SolanaChainKey, SolanaTokenRef, TokenRef } from "@hilo/graph";
import type { SolanaPrices } from "../prices/solana-prices";
import type { SwapRouter } from "../tokens/swap-router";
import type {
  SolanaBatchItem,
  SolanaPipeline,
  SolanaSettled,
  SolanaWalletOfIntent,
  SolanaWriteIntent,
} from "../tx/solana-pipeline";
import { originOf } from "./origin";
import { reasonOf } from "./reason";
import { solanaChain, solanaToken } from "./solana-values";
import {
  amountText,
  describeSpends,
  isMint,
  networkName,
  rentLine,
  solText,
  tokenLine,
  txHash,
  verifiedToken,
  walletLine,
} from "./solana-words";

/** A single swap sends one transaction. A batch's sales are numbered by their place in the list. */
const SEQ = 0;

type Wrapped = Awaited<ReturnType<SolanaClients["wrappedSol"]>>;
const NOTHING: Wrapped = { tokens: 0n, lamports: 0n };

interface Trade {
  readonly chainKey: SolanaChainKey;
  readonly owner: SolanaWalletOfIntent;
  readonly pay: MintInfo;
  readonly get: MintInfo;
  readonly raw: bigint;
  readonly slippagePct: number;
  /** The wallet's wrapped SOL, which some routes turn into SOL on the way. */
  readonly held: Wrapped;
}

interface Planned {
  readonly intent: SolanaWriteIntent;
  readonly pay: SolanaTokenRef;
  readonly raw: bigint;
  readonly quoted: bigint;
  readonly minOut: bigint;
  readonly route: string;
  /** It closes the wrapped SOL account that was there. */
  readonly unwraps: boolean;
}

/**
 * Swaps on Solana (ADR-0022, ADR-0023 §4 and §8): one, or a batch of sales under one approval.
 * Nothing has to be approved on the chain first, and a transaction expires on its own about a minute
 * after signing.
 */
export class SolanaSwaps {
  constructor(
    private readonly solana: SolanaClients,
    private readonly router: SwapRouter,
    private readonly pipeline: SolanaPipeline,
    private readonly wallet: (id: string) => SolanaWalletOfIntent,
    private readonly prices: SolanaPrices,
  ) {}

  /** An exact-input swap, wherever the token trades now (`SwapRouter`). */
  async swap(step: StepHandle, request: SwapRequest): Promise<SwapResult> {
    const chainKey = solanaChain(request.chain);
    const owner = this.wallet(request.wallet.id);
    const origin = originOf(step, SEQ, request.confirmations);
    const get = await verifiedToken(this.solana, chainKey, request.receive);
    const sent = await this.pipeline.resume({ purpose: "swap", chainKey, wallet: owner }, origin);
    if (sent !== undefined) {
      return this.#swapped(step, sent, get.token);
    }
    const pay = await verifiedToken(this.solana, chainKey, request.spend.token);
    const { intent } = await this.#plan({
      chainKey,
      owner,
      pay,
      get,
      raw: request.spend.raw,
      slippagePct: request.slippagePct,
      held:
        isMint(pay.token) && isMint(get.token)
          ? NOTHING
          : await this.solana.wrappedSol(chainKey, owner.address),
    });
    return this.#swapped(step, await this.pipeline.send(intent, origin), get.token);
  }

  /** Sells several tokens. One dialog lists every sale and approves exactly those transactions. */
  async sellBatch(step: StepHandle, request: SellBatchRequest): Promise<SaleOutcome[]> {
    const { sales, slippagePct, stopOnFailure } = request;
    const chainKey = solanaChain(request.chain);
    const owner = this.wallet(request.wallet.id);
    const receive = await verifiedToken(this.solana, chainKey, request.receive);
    const get = receive.token;
    const held = isMint(get) ? NOTHING : await this.solana.wrappedSol(chainKey, owner.address);
    const planned = new Map<number, Planned>();

    const build = async (at: number, sale: Sale): Promise<SolanaWriteIntent | undefined> => {
      const pay = await verifiedToken(this.solana, chainKey, sale.token);
      const raw =
        "amount" in sale.sell
          ? sale.sell.amount.raw
          : shareOf(await this.solana.balanceOf(owner.address, pay.token), sale.sell.percent).raw;
      if (raw === 0n) {
        return undefined;
      }
      const plan = await this.#plan({ chainKey, owner, pay, get: receive, raw, slippagePct, held });
      // Only one sale can do that, and each is simulated as if it were the first.
      if (plan.unwraps && [...planned.values()].some(({ unwraps }) => unwraps)) {
        throw new HiloError(
          "rejected",
          "This wallet holds wrapped SOL, which the first sale turns into SOL. Run the batch again to sell the rest.",
        );
      }
      planned.set(at, plan);
      return plan.intent;
    };

    step.emit({
      type: "log",
      level: "info",
      message: `Quoting and simulating ${String(sales.length)} sale${sales.length === 1 ? "" : "s"}…`,
    });
    const outcomes = await this.pipeline.sendBatch(
      sales.map((sale, at): SolanaBatchItem => ({
        target: { purpose: "swap", chainKey, wallet: owner },
        origin: originOf(step, at, request.confirmations),
        build: () => build(at, sale),
      })),
      {
        runId: step.runId,
        signal: step.signal,
        stopOnFailure,
        dialog: (ready, soFar) => {
          const all = ready.flatMap((at) => {
            const plan = planned.get(at);
            return plan === undefined ? [] : [{ at, plan }];
          });
          const total = (of: "quoted" | "minOut"): string =>
            amountText(
              get,
              all.reduce((sum, { plan }) => sum + plan[of], 0n),
            );
          return {
            title: `Sell ${String(all.length)} token${all.length === 1 ? "" : "s"} for ${get.symbol}`,
            lines: [
              ["Wallet", walletLine(owner)],
              ...all.map(
                ({ at, plan: { pay, raw, minOut, route, unwraps } }) =>
                  [
                    `${String(at + 1)}. ${pay.symbol}`,
                    `${amountText(pay, raw)} for at least ${amountText(get, minOut)}. ${route}. Token ${pay.address}${unwraps ? ". Also turns this wallet's wrapped SOL into SOL" : ""}`,
                  ] as const,
              ),
              ...soFar.flatMap((outcome, at): (readonly [string, string])[] =>
                outcome.status === "failed"
                  ? [
                      [
                        `${String(at + 1)}. ${sales[at]?.token.symbol ?? ""}`,
                        `Left out: ${reasonOf(outcome.error)}`,
                      ],
                    ]
                  : [],
              ),
              ["You get (quoted)", total("quoted")],
              ["You get at least", `${total("minOut")} (${String(slippagePct)} % slippage)`],
              ["Token received", tokenLine(get)],
              [
                "If one fails",
                stopOnFailure ? "The ones after it are not sold" : "The others are still sold",
              ],
              ["Network", networkName(chainKey)],
            ],
            describe: describeSpends(chainKey, get, ...all.map(({ plan }) => plan.pay)),
          };
        },
      },
    );
    return outcomes.map((outcome): SaleOutcome =>
      outcome.status === "sent"
        ? { status: "sold", ...this.#swapped(step, outcome.settled, get) }
        : outcome.status === "failed"
          ? { status: "failed", reason: reasonOf(outcome.error) }
          : outcome,
    );
  }

  /** What one whole `token` is worth in `quote`. */
  /** What one whole token is worth, read on chain where possible (`SolanaPrices`). */
  async price(token: SolanaTokenRef, scriptQuote: TokenRef): Promise<Price> {
    return this.prices.price(token, solanaToken(scriptQuote));
  }

  async #plan(trade: Trade): Promise<Planned> {
    const { chainKey, owner, raw, slippagePct, held } = trade;
    const pay = trade.pay.token;
    const get = trade.get.token;
    if (pay.address === get.address) {
      throw new HiloError("bad-value", "Pick two different tokens to swap.");
    }
    if (isWrapped(pay) || isWrapped(get)) {
      throw new HiloError("bad-value", "Pick SOL instead of wrapped SOL: Hilo wraps it for you.");
    }
    const route = await this.router.route({
      chainKey,
      owner,
      pay: trade.pay,
      get: trade.get,
      amount: raw,
      slippagePct,
      wrapped: held.lamports,
    });
    const { quoted, minOut } = route;
    const lines: [string, string][] = [];
    let rent = route.rent;
    if (isMint(get)) {
      const account = await associatedTokenAddress(owner.address, get);
      if (!(await this.solana.accountExists(chainKey, account))) {
        const own = await this.solana.rentExemption(chainKey, trade.get.accountSize);
        rent += own;
        lines.push(["Account rent", rentLine(chainKey, own, "this wallet's", get)]);
      }
    }
    let deposit = route.rent;
    for (const { token, rent: own } of route.passing ?? []) {
      deposit -= own;
      lines.push([
        "Account rent",
        `${rentLine(chainKey, own, "this wallet's", token)}, which the route passes through`,
      ]);
    }
    if (deposit > 0n) {
      lines.push(["Launchpad deposit", `${solText(chainKey, deposit)}, for its own accounts`]);
    }
    // Wrapped SOL that was already there comes out as SOL when the route closes its account. It must
    // count as leaving, and must not count as received.
    const wrapped = route.unwraps ? held : NOTHING;
    if (wrapped.tokens > 0n) {
      const text = solText(chainKey, wrapped.tokens);
      lines.push(["Also unwraps", `${text} this wallet holds as wrapped SOL`]);
    }
    // What arrives in SOL besides the proceeds: the wrapped SOL, less the deposits.
    const extra = isMint(get) ? 0n : wrapped.lamports - route.rent;
    const intent: SolanaWriteIntent = {
      purpose: "swap",
      chainKey,
      wallet: owner,
      to: route.program,
      instructions: route.instructions,
      ...(route.lookupTables === undefined ? {} : { lookupTables: route.lookupTables }),
      slippagePct,
      spends: [
        { token: pay.address, amount: raw },
        ...(wrapped.tokens > 0n ? [{ token: WRAPPED_SOL_MINT, amount: wrapped.tokens }] : []),
      ],
      rent,
      receives: { token: get.address, amount: minOut + extra },
      title: `Swap ${amountText(pay, raw)} for ${get.symbol}`,
      lines: [
        ["Wallet", walletLine(owner)],
        ["You pay", amountText(pay, raw)],
        ["Token paid", tokenLine(pay)],
        ["You get (quoted)", amountText(get, quoted)],
        ["You get at least", `${amountText(get, minOut)} (${String(slippagePct)} % slippage)`],
        ["Token received", tokenLine(get)],
        ["Route", route.text],
        ...lines,
        ["Expires", "About a minute after signing"],
        ["Network", networkName(chainKey)],
      ],
      describe: describeSpends(chainKey, pay, get),
      meta: { quoted: quoted.toString(), unwrapped: extra.toString() },
    };
    const unwraps = wrapped.lamports > 0n;
    return { intent, pay, raw, quoted, minOut, route: route.text, unwraps };
  }

  #swapped(step: StepHandle, settled: SolanaSettled, token: SolanaTokenRef): SwapResult {
    const { changes, tx } = settled;
    const { quoted = "0", unwrapped = "0" } = tx.summary.meta ?? {};
    const raw = isMint(token)
      ? (changes.tokens.get(token.address)?.raw ?? 0n)
      : changes.sol - BigInt(unwrapped);
    if (raw < (BigInt(quoted) * 99n) / 100n) {
      step.emit({
        type: "log",
        level: "warn",
        message: `Received ${amountText(token, raw)}, but ${amountText(token, BigInt(quoted))} was quoted. This token may take a fee on every transfer.`,
      });
    }
    return { tx: txHash(settled), received: { raw, decimals: token.decimals, token } };
  }
}

function isWrapped(token: SolanaTokenRef): boolean {
  return token.address === WRAPPED_SOL_MINT;
}
