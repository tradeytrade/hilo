import {
  NoRouteError,
  bestQuote,
  buildSwap,
  minimumOut,
  type ChainClients,
  type Quote,
  type SwapToken,
} from "@hilo/chain";
import {
  HiloError,
  type ApproveRequest,
  type Clock,
  type StepHandle,
  type SwapRequest,
  type SwapResult,
  type TransferRequest,
  endsBatch,
  shareOf,
  type SaleOutcome,
  type SellBatchRequest,
  type Price,
} from "@hilo/engine";
import { afterLanding } from "./after-landing";
import { expiresText } from "./expires-text";
import { reasonOf } from "./reason";
import {
  STABLECOINS,
  findChain,
  formatAmount,
  type Amount,
  type ChainKey,
  type EvmTokenRef,
  type TokenRef,
  type TxHash,
} from "@hilo/graph";
import { evmAddress, evmChain, evmToken } from "./evm-values";
import {
  encodeFunctionData,
  erc20Abi,
  formatUnits,
  getAddress,
  isAddressEqual,
  zeroAddress,
  type Address,
} from "viem";
import { originOf } from "./origin";
import type { TxPipeline, WalletOfIntent, WriteIntent } from "../tx/pipeline";
import type { Spend } from "../tx/tx-store";

/** Approve (0) then swap (1): fixed positions, so a resume finds each one where it was. */
const SEQ = { approve: 0, swap: 1, single: 0 } as const;
/** A sale of a batch takes an approval and a swap. */
const SEQ_PER_SALE = 2;

function walletLine(wallet: WalletOfIntent): string {
  return `${wallet.label} (${wallet.address})`;
}

function tokenName(token: TokenRef): string {
  return token.address === "native" ? "the native coin" : token.address;
}

/** Hilo knows that the coin and the network's stablecoin arrive whole. Other tokens may not. */
function mayTakeFee(chainKey: string, { address }: EvmTokenRef): boolean {
  const stable = STABLECOINS[chainKey as ChainKey];
  return address !== "native" && address.toLowerCase() !== stable?.address.toLowerCase();
}

/** The symbol and, for an ERC-20, the contract it really is. */
function tokenLine(token: TokenRef): string {
  return token.address === "native"
    ? `${token.symbol} (native coin)`
    : `${token.symbol} (${token.address})`;
}

/**
 * The real on-chain capabilities (M5). Each one builds a transaction and hands it to the pipeline,
 * which simulates, checks limits, asks for confirmation and only then signs.
 */
export class OnchainActions {
  constructor(
    private readonly chains: ChainClients,
    private readonly pipeline: TxPipeline,
    private readonly wallet: (id: string) => WalletOfIntent,
    private readonly clock: Clock,
  ) {}

  #describe(token: TokenRef): (spend: Spend) => string {
    return (spend) => `${formatUnits(spend.amount, token.decimals)} ${token.symbol}`;
  }

  #networkName(chainKey: string): string {
    return findChain(chainKey)?.name ?? chainKey;
  }

  /**
   * The token as the chain describes it. A script's own symbol and decimals are never shown or
   * used: a script could call 10^12 USDC "1 USDC". Refuses a mismatch, or a token of another chain.
   */
  async #verified(chainKey: string, script: TokenRef): Promise<EvmTokenRef> {
    const network = this.#networkName(chainKey);
    const token = evmToken(script);
    if (token.chainId !== this.chains.config(chainKey).chainId) {
      throw new HiloError(
        "bad-value",
        `${token.symbol} here is a token of another network (chain ${String(token.chainId)}), but this step runs on ${network}. Pick the token again for ${network}.`,
      );
    }
    const real = await this.chains.tokenInfo(chainKey, token.address);
    if (real.symbol !== token.symbol || real.decimals !== token.decimals) {
      throw new HiloError(
        "bad-value",
        `The script calls ${tokenName(token)} "${token.symbol}" with ${String(token.decimals)} decimals, but on ${network} it is "${real.symbol}" with ${String(real.decimals)} decimals. Nothing was sent: the amounts shown would be wrong. Pick the token again with a Token block.`,
      );
    }
    return real;
  }

  /** The amount in the chain's own description of its token. */
  async #verifiedAmount(
    chainKey: string,
    amount: Amount,
  ): Promise<Amount & { readonly token: EvmTokenRef }> {
    const token = await this.#verified(chainKey, amount.token);
    return { raw: amount.raw, decimals: token.decimals, token };
  }

  async transfer(step: StepHandle, request: TransferRequest): Promise<TxHash> {
    const chainKey = this.chains.keyOf(evmChain(request.chain).chainId);
    const from = this.wallet(request.from.id);
    const amount = await this.#verifiedAmount(chainKey, request.amount);
    const { token, raw } = amount;
    const to = getAddress(evmAddress(request.to));
    if (isAddressEqual(to, zeroAddress)) {
      throw new HiloError(
        "bad-value",
        "Refusing to send to the zero address: the funds would be lost.",
      );
    }
    if (token.address !== "native" && isAddressEqual(to, token.address)) {
      throw new HiloError(
        "bad-value",
        `Refusing to send ${token.symbol} to its own contract: the tokens would be lost.`,
      );
    }
    const intent: WriteIntent = {
      purpose: "transfer",
      chainKey,
      wallet: from,
      ...(token.address === "native"
        ? { to, data: "0x", value: raw }
        : {
            to: token.address,
            data: encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, raw] }),
            value: 0n,
          }),
      spends: [{ token: token.address, amount: raw }],
      title: `Send ${formatAmount(amount)}`,
      lines: [
        ["From", walletLine(from)],
        ["To", to],
        ["Amount", formatAmount(amount)],
        ["Token", tokenLine(token)],
        ["Network", this.#networkName(chainKey)],
      ],
      describe: this.#describe(token),
    };
    const { tx } = await this.pipeline.send(
      intent,
      originOf(step, SEQ.single, request.confirmations),
    );
    return { chainId: tx.chainId, hash: tx.hash };
  }

  async approve(step: StepHandle, request: ApproveRequest): Promise<TxHash> {
    const chainKey = this.chains.keyOf(evmChain(request.chain).chainId);
    const owner = this.wallet(request.owner.id);
    if (request.amount.token.address === "native") {
      throw new HiloError("bad-value", "The native coin needs no approval. Use an ERC-20 token.");
    }
    const { token, raw } = await this.#verifiedAmount(chainKey, request.amount);
    if (token.address === "native") {
      throw new HiloError("bad-value", "The native coin needs no approval. Use an ERC-20 token.");
    }
    const { tx } = await this.pipeline.send(
      this.#approval(
        chainKey,
        owner,
        { ...token, address: token.address },
        getAddress(request.spender),
        raw,
        "the spender",
      ),
      originOf(step, SEQ.single, request.confirmations),
    );
    return { chainId: tx.chainId, hash: tx.hash };
  }

  /** Revokes (approves 0) outside a run: the Revoke approvals utility. */
  async revoke(
    chainKey: string,
    walletId: string,
    token: TokenRef,
    spender: Address,
  ): Promise<TxHash> {
    if (token.address === "native") {
      throw new HiloError("bad-value", "The native coin has no approvals.");
    }
    const real = await this.#verified(chainKey, token);
    if (real.address === "native") {
      throw new HiloError("bad-value", "The native coin has no approvals.");
    }
    const intent = this.#approval(
      chainKey,
      this.wallet(walletId),
      { ...real, address: real.address },
      spender,
      0n,
      spender,
    );
    const { tx } = await this.pipeline.send(intent, {
      runId: undefined,
      stepKey: undefined,
      seq: 0,
      confirmations: 1,
    });
    return { chainId: tx.chainId, hash: tx.hash };
  }

  #approval(
    chainKey: string,
    owner: WalletOfIntent,
    token: EvmTokenRef & { address: Address },
    spender: Address,
    raw: bigint,
    spenderName: string,
  ): WriteIntent {
    const amount: Amount = { raw, decimals: token.decimals, token };
    return {
      purpose: raw === 0n ? "revoke" : "approve",
      chainKey,
      wallet: owner,
      to: token.address,
      data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, raw] }),
      value: 0n,
      spends: [],
      approval: { token: token.address, amount: raw },
      title:
        raw === 0n
          ? `Revoke ${token.symbol} approval`
          : `Allow ${spenderName} to spend ${formatAmount(amount)}`,
      lines: [
        ["Wallet", walletLine(owner)],
        ["Token", `${token.symbol} (${token.address})`],
        ["Spender", spender],
        ["Amount", raw === 0n ? "0 (revoked)" : `${formatAmount(amount)}, exactly`],
        ["Network", this.#networkName(chainKey)],
      ],
      describe: this.#describe(token),
    };
  }

  /**
   * Exact-input swap on the network's V3 exchange: best fee tier from its quoter, at most `slippagePct` below the quote,
   * a deadline, and an exact approval of the amount spent (never unlimited).
   */
  swap(step: StepHandle, request: SwapRequest): Promise<SwapResult> {
    return this.#swap(step, request, 0);
  }

  /**
   * Sells several tokens, one after another. Each keeps its own dialogs (ADR-0023 §8): an approval
   * has to be mined before the swap that uses it can even be simulated.
   */
  async sellBatch(step: StepHandle, request: SellBatchRequest): Promise<SaleOutcome[]> {
    const { sales, stopOnFailure, ...rest } = request;
    const chainKey = this.chains.keyOf(evmChain(request.chain).chainId);
    const owner = this.wallet(request.wallet.id);
    const outcomes: SaleOutcome[] = [];
    let stopped = false;
    for (const [i, { token, sell }] of sales.entries()) {
      const first = i * SEQ_PER_SALE;
      try {
        // What an earlier attempt sold is no longer in the balance.
        const before = this.pipeline.store.forStep(step.runId, step.stepKey, first + SEQ.swap);
        const sold = before?.summary.meta?.sold;
        const { address } = await this.#verified(chainKey, token);
        const held = async (): Promise<bigint> =>
          (await this.chains.balanceOf(owner.address, evmToken({ ...token, address } as TokenRef)))
            .raw;
        const raw =
          sold !== undefined
            ? BigInt(sold)
            : "amount" in sell
              ? sell.amount.raw
              : shareOf({ raw: await held(), decimals: token.decimals, token }, sell.percent).raw;
        if (stopped || raw === 0n) {
          outcomes.push({ status: "skipped" });
          continue;
        }
        const spend = { raw, decimals: token.decimals, token };
        outcomes.push({
          status: "sold",
          ...(await this.#swap(step, { ...rest, spend }, first)),
        });
      } catch (error) {
        if (endsBatch(error)) {
          throw error;
        }
        outcomes.push({ status: "failed", reason: reasonOf(error) });
        stopped ||= stopOnFailure;
      }
    }
    return outcomes;
  }

  /** `first` is where this swap's transactions start among the step's. */
  async #swap(step: StepHandle, request: SwapRequest, first: number): Promise<SwapResult> {
    const chainKey = this.chains.keyOf(evmChain(request.chain).chainId);
    const owner = this.wallet(request.wallet.id);
    const spend = await this.#verifiedAmount(chainKey, request.spend);
    const spendToken = spend.token;
    const receiveToken = await this.#verified(chainKey, request.receive);
    const tokenIn: SwapToken = spendToken.address;
    const tokenOut: SwapToken = receiveToken.address;
    if (tokenIn === tokenOut) {
      throw new HiloError("bad-value", "Pick two different tokens to swap.");
    }
    const deployment = await this.chains.dex(chainKey);
    const amountIn = spend.raw;
    // On a resume after the swap itself was sent, the approval was used (or is not needed):
    // asking for it again would only leave an allowance behind.
    const swapSent =
      this.pipeline.store.forStep(step.runId, step.stepKey, first + SEQ.swap) !== undefined;

    if (tokenIn !== "native" && !swapSent) {
      const allowance = await this.chains.rpc(chainKey, "reading an allowance", (client) =>
        client.readContract({
          address: tokenIn,
          abi: erc20Abi,
          functionName: "allowance",
          args: [owner.address, deployment.router],
        }),
      );
      const approvedBefore =
        this.pipeline.store.forStep(step.runId, step.stepKey, first + SEQ.approve) !== undefined;
      if (allowance < amountIn || approvedBefore) {
        await this.pipeline.send(
          {
            ...this.#approval(
              chainKey,
              owner,
              { ...spendToken, address: tokenIn },
              deployment.router,
              amountIn,
              deployment.venue,
            ),
            approvalSpentByNextTx: true,
            approvalBuys: tokenOut,
          },
          originOf(step, first + SEQ.approve, 1),
        );
      }
    }

    const quote = await this.#quote(chainKey, spendToken, receiveToken, amountIn);
    const minOut = minimumOut(quote.amountOut, request.slippagePct);
    const deadline = BigInt(Math.floor(this.clock.now() / 1000) + request.deadlineSeconds);
    const call = buildSwap({
      deployment,
      tokenIn,
      tokenOut,
      fee: quote.fee,
      amountIn,
      amountOutMinimum: minOut,
      recipient: owner.address,
      deadline,
    });
    const before = await this.#balance(chainKey, owner.address, receiveToken);
    const receive = (raw: bigint): string =>
      formatAmount({ raw, decimals: receiveToken.decimals, token: receiveToken });
    const { tx, receipt } = await this.pipeline.send(
      {
        purpose: "swap",
        chainKey,
        wallet: owner,
        to: call.to,
        data: call.data,
        value: call.value,
        spends: [{ token: tokenIn, amount: amountIn }],
        title: `Swap ${formatAmount(spend)} for ${receiveToken.symbol}`,
        lines: [
          ["Wallet", walletLine(owner)],
          ["You pay", formatAmount(spend)],
          ["Token paid", tokenLine(spendToken)],
          ["You get (quoted)", receive(quote.amountOut)],
          [
            "You get at least",
            `${receive(minOut)} (${String(request.slippagePct)} % slippage${mayTakeFee(chainKey, receiveToken) ? "; less if the token takes a fee on transfers" : ""})`,
          ],
          ["Token received", tokenLine(receiveToken)],
          ["Route", `${deployment.venue}, ${String(quote.fee / 10_000)} % pool`],
          ["Router", deployment.router],
          ["Expires", expiresText(Number(deadline) * 1000, request.deadlineSeconds)],
          ["Network", this.#networkName(chainKey)],
        ],
        describe: this.#describe(spendToken),
        meta: {
          before: before.toString(),
          sold: amountIn.toString(),
          quoted: quote.amountOut.toString(),
          minOut: minOut.toString(),
        },
      },
      originOf(step, first + SEQ.swap, request.confirmations),
    );
    const meta = tx.summary.meta ?? {};
    const after = await afterLanding(
      () => this.#balance(chainKey, owner.address, receiveToken, receipt.blockNumber),
      receiveToken.symbol,
      step.signal,
    );
    // For the native coin, the wallet also paid the network fee out of the same balance.
    const raw = after - BigInt(meta.before ?? "0") + (tokenOut === "native" ? receipt.fee : 0n);
    const quoted = BigInt(meta.quoted ?? "0");
    if (raw < (quoted * 99n) / 100n) {
      step.emit({
        type: "log",
        level: "warn",
        message: `Received ${receive(raw)}, but ${receive(quoted)} was quoted. This token may take a fee on every transfer.`,
      });
    }
    return {
      tx: { chainId: tx.chainId, hash: tx.hash },
      received: { raw, decimals: receiveToken.decimals, token: receiveToken },
    };
  }

  /** What one whole `token` is worth in `quote`, from the best pool of the network's exchange. */
  async price(scriptToken: TokenRef, scriptQuote: TokenRef): Promise<Price> {
    const [token, quote] = [evmToken(scriptToken), evmToken(scriptQuote)];
    const chainKey = this.chains.keyOf(token.chainId);
    const one = 10n ** BigInt(token.decimals);
    const { amountOut } = await this.#quote(chainKey, token, quote, one);
    const { venue } = await this.chains.dex(chainKey);
    return {
      amount: { raw: amountOut, decimals: quote.decimals, token: quote },
      source: `${venue} quote`,
    };
  }

  /** The best pool for a trade on the network's exchange, or which pair it has none for. */
  async #quote(
    chainKey: string,
    from: EvmTokenRef,
    to: EvmTokenRef,
    amountIn: bigint,
  ): Promise<Quote> {
    const deployment = await this.chains.dex(chainKey);
    try {
      return await this.chains.rpc(chainKey, `asking ${deployment.venue} for a quote`, (client) =>
        bestQuote(client, deployment, from.address, to.address, amountIn),
      );
    } catch (error) {
      if (error instanceof NoRouteError) {
        throw new HiloError(
          "node-failed",
          `${deployment.venue} has no pool for ${from.symbol} and ${to.symbol} on ${this.#networkName(chainKey)}. Try another pair, or check the token.`,
        );
      }
      throw error;
    }
  }

  #balance(
    chainKey: string,
    owner: Address,
    token: EvmTokenRef,
    blockNumber?: bigint,
  ): Promise<bigint> {
    return this.chains.rpc(chainKey, "reading a balance", (client) =>
      token.address === "native"
        ? client.getBalance({
            address: owner,
            ...(blockNumber === undefined ? {} : { blockNumber }),
          })
        : client.readContract({
            address: token.address,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [owner],
            ...(blockNumber === undefined ? {} : { blockNumber }),
          }),
    );
  }
}
