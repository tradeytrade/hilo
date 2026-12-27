import {
  KNOWN_CHAINS,
  STABLECOINS,
  amountOf,
  chainKeyOf,
  familyOfChain,
  tokenKey,
  formatAmount,
  isSameToken,
  multiplyAmount,
  nativeToken,
  networkOfChain,
  parseAmount,
  subtractAmounts,
  type Address,
  type Amount,
  type AnyAddress,
  type ChainFamily,
  type ChainKey,
  type ChainRef,
  type SolanaAddress,
  type TokenRef,
  type TxHash,
  type WalletRef,
} from "@hilo/graph";
import {
  NO_EVM_BUNDLES,
  NO_EVM_HOLDINGS,
  assertBundle,
  type BundleHost,
  type ApproveRequest,
  type CapabilityHost,
  type ConfirmRequest,
  type CreateTokenRequest,
  type CreatedToken,
  type HostCapabilities,
  type SafetyReport,
  type Sale,
  type SaleOutcome,
  type StepHandle,
  type SwapRequest,
  type SwapResult,
  type TransferRequest,
} from "../capabilities";
import { SimulatedClock, type Clock } from "../clock";
import { HiloError, endsBatch } from "../errors";
import { fakeBase58, fakeHex } from "./fake-hex";
import { SIMULATED_CURVE, SimulatedTokens, assertSolanaToken } from "./simulated-tokens";

type Send = (
  from: WalletRef,
  chain: ChainRef,
  gas: bigint,
  confirmations: number,
  summary: string,
  apply: () => void,
  /** Solana: the transfer creates the recipient's token account, so the sender pays its rent. */
  createsTokenAccount?: boolean,
) => Promise<TxHash>;

export interface SimulatedWorldOptions {
  /**
   * Labels of the EVM wallets that exist at the start. Each gets 1 ETH or BNB, or 1,000 POL, per
   * network.
   */
  readonly wallets?: readonly string[];
  /** Labels of the Solana wallets that exist at the start, funded the same way. */
  readonly solanaWallets?: readonly string[];
  readonly clock?: Clock;
  /** Answers confirmations. Approves by default. */
  readonly confirm?: (request: ConfirmRequest) => boolean;
}

const START_TIME = Date.UTC(2026, 0, 5, 9, 0, 0); // a Monday at 09:00
const BLOCK_MS = 2_000;
const GAS_PRICE = 1_000_000_000n;
const GAS = { native: 21_000n, token: 65_000n, approve: 46_000n, swap: 180_000n } as const;
const POOL_FEE_BPS = 30n;
/** Solana: the base fee per signature, and the rent a new token account holds (simulated values). */
const SOLANA_FEE_LAMPORTS = 5_000n;
const SOLANA_PRIORITY_LAMPORTS = 10_000n;
const SOLANA_TOKEN_ACCOUNT_RENT = 2_039_280n;
const USD_DECIMALS = 8;
/** Made-up prices of the native coins, near enough to real ones for amounts to make sense. */
const COIN_DEFAULT_CENTS = 200_000n; // ETH
const COIN_USD_CENTS: ReadonlyMap<string, bigint> = new Map([
  ["SOL", 15_000n],
  ["BNB", 80_000n],
  ["tBNB", 80_000n],
  ["POL", 10n],
]);
/** Made-up tokens each Solana wallet starts with, so blocks that list holdings have some. */
const SAMPLE_TOKENS = ["SAMPLE1", "SAMPLE2"].map((symbol) => ({
  symbol,
  address: fakeBase58(`sample:${symbol}`, 32) as SolanaAddress,
}));

const SAFE: SafetyReport = {
  riskScore: 10,
  sellable: true,
  buyTaxPct: 0,
  sellTaxPct: 0,
  blocking: [],
  adminControls: [],
  warnings: [],
};

/** Stands in for a DEX router. Not a real contract. */
export const SIMULATED_ROUTER: Address = `0x${fakeHex("router", 40)}`;

/**
 * An in-memory world for simulation mode: wallets, balances, allowances, prices and token taxes.
 * Deterministic. Repeating a step (retry or resume) returns the first result instead of acting
 * again, which is the contract the real runner follows with its transaction journal.
 */
export class SimulatedWorld implements CapabilityHost {
  readonly clock: Clock;
  readonly #confirm: (request: ConfirmRequest) => boolean;
  readonly #wallets: WalletRef[] = [];
  readonly #tokens = new Map<string, TokenRef>();
  readonly #balances = new Map<string, bigint>();
  /** Wallets Remove Wallet took out of this simulation. */
  readonly #removed = new Set<string>();
  readonly #allowances = new Map<string, bigint>();
  readonly #prices = new Map<string, bigint>();
  readonly #safety = new Map<string, SafetyReport>();
  readonly #done = new Map<string, unknown>();
  readonly #notifications: string[] = [];
  readonly #made = new SimulatedTokens();
  #txCount = 0;
  /** Bundles being collected: what to put back if they come to nothing. */
  readonly #bundles = new Map<
    string,
    {
      readonly balances: Map<string, bigint>;
      readonly writes: { readonly from: WalletRef; readonly chain: ChainRef }[];
    }
  >();

  readonly bundles: BundleHost = {
    signed: (runId, key) => this.#done.has(bundleKey(runId, key)),
    begin: (runId, key) => {
      this.#bundles.set(bundleKey(runId, key), { balances: new Map(this.#balances), writes: [] });
    },
    end: (runId, key) => {
      const id = bundleKey(runId, key);
      const open = this.#bundles.get(id);
      this.#bundles.delete(id);
      if (open !== undefined && !this.#done.has(id)) {
        restore(this.#balances, open.balances);
      }
    },
  };

  constructor(options: SimulatedWorldOptions = {}) {
    this.clock = options.clock ?? new SimulatedClock(START_TIME);
    this.#confirm = options.confirm ?? (() => true);
    for (const label of options.wallets ?? ["Main", "Savings", "Test"]) {
      this.#fund(this.#addWallet(label));
    }
    for (const label of options.solanaWallets ?? []) {
      this.#fund(this.#addWallet(label, "solana"));
    }
  }

  /**
   * Plays with a wallet that exists elsewhere (e.g. in the runner), funded like the others. Only
   * its public data is known, so nothing here can sign for it.
   */
  adoptWallet(wallet: WalletRef): void {
    if (!this.#wallets.some((known) => known.id === wallet.id)) {
      this.#wallets.push(wallet);
      this.#fund(wallet);
    }
  }

  #fund(wallet: WalletRef): void {
    const family = wallet.family ?? "evm";
    for (const chain of KNOWN_CHAINS) {
      if (chain.family === family) {
        this.setBalance(
          wallet.address,
          parseAmount(String(networkOfChain(chain.key)?.coinScale ?? 1), nativeToken(chain.key)),
        );
        if (chain.family === "solana") {
          for (const sample of SAMPLE_TOKENS) {
            const token: TokenRef = {
              family: "solana",
              chain: chain.key,
              ...sample,
              decimals: 6,
              program: "token",
            };
            this.setBalance(wallet.address, parseAmount("10", token));
          }
        }
      }
    }
  }

  // --- Setup and inspection (for tests and the editor) ---

  get wallets(): readonly WalletRef[] {
    return this.#wallets;
  }

  get notifications(): readonly string[] {
    return this.#notifications;
  }

  get txCount(): number {
    return this.#txCount;
  }

  addToken(token: TokenRef, priceUsd: string): void {
    this.#tokens.set(tokenKey(token), token);
    const scale: TokenRef = { ...token, symbol: "USD", decimals: USD_DECIMALS };
    this.#prices.set(tokenKey(token), parseAmount(priceUsd, scale).raw);
  }

  setSafety(token: TokenRef, report: Partial<SafetyReport>): void {
    this.#safety.set(tokenKey(token), { ...SAFE, ...report });
  }

  setBalance(owner: AnyAddress, amount: Amount): void {
    this.#remember(amount.token);
    this.#balances.set(accountKey(owner, amount.token), amount.raw);
  }

  #remember(token: TokenRef): void {
    if (!this.#tokens.has(tokenKey(token))) {
      this.#tokens.set(tokenKey(token), token);
    }
  }

  balance(owner: AnyAddress, token: TokenRef): Amount {
    return amountOf(this.#balances.get(accountKey(owner, token)) ?? 0n, token);
  }

  allowance(owner: AnyAddress, spender: AnyAddress, token: TokenRef): Amount {
    return amountOf(this.#allowances.get(allowanceKey(owner, spender, token)) ?? 0n, token);
  }

  // --- Capabilities ---

  forStep(step: StepHandle): HostCapabilities {
    let calls = 0;
    /** Runs once per (run, step, call), however often the step repeats. */
    const memo = async <T>(action: () => T): Promise<T> => {
      const key = JSON.stringify([step.runId, step.stepKey, calls]);
      calls += 1;
      await Promise.resolve();
      if (this.#done.has(key)) {
        return this.#done.get(key) as T;
      }
      const result = action();
      this.#done.set(key, result);
      return result;
    };
    const once = <T>(action: () => T): Promise<T> =>
      memo(() => {
        step.beginIrreversible();
        return action();
      });
    const send: Send = async (from, chain, gas, confirmations, summary, apply, createsAccount) => {
      assertWalletOnChain(from, chain);
      if (step.bundle?.phase === "collect") {
        if (chain.family !== "solana") {
          throw new HiloError("bad-value", NO_EVM_BUNDLES);
        }
        this.#bundles.get(bundleKey(step.runId, step.bundle.key))?.writes.push({ from, chain });
      }
      // Recorded when submitted, not when confirmed: stopping during the wait must not resend.
      const tx = await once(() =>
        this.#submit(step, {
          from,
          chain,
          gas,
          summary,
          apply,
          createsTokenAccount: createsAccount === true,
        }),
      );
      if (step.bundle === undefined) {
        await this.clock.sleep(BLOCK_MS * confirmations, step.signal);
      } else {
        step.emit({ type: "tx:submitted", tx, summary });
      }
      step.emit({ type: "tx:confirmed", tx });
      return tx;
    };

    const approve = (request: ApproveRequest): Promise<TxHash> =>
      send(
        request.owner,
        request.chain,
        GAS.approve,
        request.confirmations,
        `Approve ${formatAmount(request.amount)}`,
        () => {
          this.#allowances.set(
            allowanceKey(request.owner.address, request.spender, request.amount.token),
            request.amount.raw,
          );
        },
      );

    return {
      wallets: {
        list: () => Promise.resolve(this.#wallets.filter(({ id }) => !this.#removed.has(id))),
        get: async (id) => {
          await Promise.resolve();
          const wallet = this.#wallets.find((candidate) => candidate.id === id);
          if (wallet === undefined) {
            throw new HiloError("unknown-wallet", `There is no wallet with the ID "${id}".`);
          }
          if (this.#removed.has(id)) {
            throw new HiloError(
              "unknown-wallet",
              `${wallet.label} was removed earlier in this simulation.`,
            );
          }
          return wallet;
        },
        remove: async (wallet) => {
          await Promise.resolve();
          return this.#remove(wallet);
        },
        create: (label, family) => once(() => this.#addWallet(label, family)),
        balanceOf: async (owner, token) => {
          await Promise.resolve();
          return this.balance(owner, token);
        },
      },
      chain: {
        tokenInfo: async (chain, address) => {
          await Promise.resolve();
          return this.#tokenInfo(chain, address);
        },
        transfer: async (request) => {
          assertOnChain(request.amount.token, request.chain);
          return send(
            request.from,
            request.chain,
            request.amount.token.address === "native" ? GAS.native : GAS.token,
            request.confirmations,
            describeTransfer(request),
            () => {
              this.#move(request.from.address, request.to, request.amount);
            },
            this.#needsTokenAccount(request.to, request.amount.token),
          );
        },
        approve: async (request) => {
          assertOnChain(request.amount.token, request.chain);
          if (familyOfChain(request.chain) === "solana") {
            throw new HiloError(
              "node-failed",
              "Solana tokens have no approvals: a swap or transfer is signed by the owner directly. Remove the Approve block.",
            );
          }
          return approve(request);
        },
      },
      dex: {
        swap: (request) => this.#swap(request, memo, approve, send),
        sellBatch: async (request) => {
          const { sales, stopOnFailure, ...rest } = request;
          const outcomes: SaleOutcome[] = [];
          for (const sale of sales) {
            const stopped = stopOnFailure && outcomes.some(({ status }) => status === "failed");
            const spend = await memo(() => this.#toSell(request.wallet.address, sale));
            if (stopped || spend.raw === 0n) {
              outcomes.push({ status: "skipped" });
              continue;
            }
            try {
              const result = await this.#swap({ ...rest, spend }, memo, approve, send);
              outcomes.push({ status: "sold", ...result });
            } catch (error) {
              if (!(error instanceof HiloError) || endsBatch(error)) {
                throw error;
              }
              outcomes.push({ status: "failed", reason: error.message });
            }
          }
          return outcomes;
        },
        price: async (token, quote) => {
          await Promise.resolve();
          return {
            amount: this.#convert(amountOf(10n ** BigInt(token.decimals), token), quote),
            source: "simulation",
          };
        },
      },
      tokens: {
        create: (request) => this.#createToken(request, memo, send),
        mintTo: async ({ wallet, to, amount, chain, confirmations }) => {
          assertSolanaToken(amount.token, chain);
          const summary = `Mint ${formatAmount(amount)} to ${to}`;
          const opens = this.#needsTokenAccount(to, amount.token);
          return send(
            wallet,
            chain,
            GAS.token,
            confirmations,
            summary,
            () => {
              this.#made.require(amount.token, "mint", wallet.address);
              this.#credit(to, amount);
            },
            opens,
          );
        },
        revokeAuthority: async ({ wallet, token, authorities, chain, confirmations }) => {
          assertSolanaToken(token, chain);
          const summary = `Revoke the ${authorities.join(", ")} authority of ${token.symbol}`;
          return send(wallet, chain, GAS.token, confirmations, summary, () => {
            const held = this.#made.held(token, authorities);
            for (const kind of held.length === 0 ? authorities : held) {
              this.#made.require(token, kind, wallet.address);
            }
            this.#made.revoke(token, held);
          });
        },
        status: async (token) => {
          await Promise.resolve();
          return this.#made.status(token);
        },
        holdings: async (owner, chain) => {
          await Promise.resolve();
          if (chain.family !== "solana") {
            throw new HiloError("bad-value", NO_EVM_HOLDINGS);
          }
          return [...this.#tokens.values()]
            .filter((token) => token.address !== "native" && chainKeyOf(token) === chain.key)
            .map((token) => ({
              amount: this.balance(owner, token),
              frozen: false,
              collectible: false,
            }))
            .filter(({ amount }) => amount.raw > 0n);
        },
        graduate: async ({ wallet, token, chain, confirmations }) => {
          assertSolanaToken(token, chain);
          return send(wallet, chain, GAS.token, confirmations, `Graduate ${token.symbol}`, () => {
            this.#made.graduate(token);
          });
        },
      },
      bundle: {
        send: async ({ tip, confirmations }) => {
          const id = bundleKey(step.runId, step.stepKey);
          const known = this.#done.get(id);
          if (known !== undefined) {
            return { landed: true, count: known as number };
          }
          const writes = this.#bundles.get(id)?.writes ?? [];
          assertBundle(writes.map(({ chain }) => chain.key));
          step.beginIrreversible();
          const last = writes.at(-1);
          if (last !== undefined) {
            this.#debit(last.from.address, amountOf(tip.raw, nativeToken(last.chain.key)));
          }
          this.#done.set(id, writes.length);
          await this.clock.sleep(BLOCK_MS * confirmations, step.signal);
          return { landed: true, count: writes.length };
        },
      },
      safety: {
        checkToken: async (token) => {
          await Promise.resolve();
          return this.#safetyOf(token);
        },
      },
      confirm: {
        request: async (request) => {
          await Promise.resolve();
          return this.#confirm(request);
        },
      },
      notify: {
        send: (message) =>
          once(() => {
            this.#notifications.push(message);
            step.emit({ type: "log", level: "info", message: `Notification: ${message}` });
          }),
      },
    };
  }

  async #createToken(
    request: CreateTokenRequest,
    memo: <T>(action: () => T) => Promise<T>,
    send: Send,
  ): Promise<CreatedToken> {
    const { wallet, chain, options, confirmations } = request;
    const { token, supply } = await memo(() => this.#made.plan(request));
    const summary = `Create token ${token.symbol}`;
    const tx = await send(
      wallet,
      chain,
      GAS.token,
      confirmations,
      summary,
      () => {
        this.#tokens.set(tokenKey(token), token);
        if (options.provider === "native") {
          this.#made.created(token, wallet.address, options.revoke);
        } else {
          const { sol, tokens } = SIMULATED_CURVE;
          this.#prices.set(tokenKey(token), (this.#price(nativeToken(chain.key)) * sol) / tokens);
          this.#made.launched(token, options);
          if (options.firstBuy !== undefined) {
            this.#debit(wallet.address, options.firstBuy);
            this.#made.traded(options.firstBuy, supply);
          }
        }
        this.#credit(wallet.address, supply);
      },
      true,
    );
    return { tx, token, received: supply };
  }

  #toSell(owner: AnyAddress, { token, sell }: Sale): Amount {
    return "amount" in sell ? sell.amount : shareOf(this.balance(owner, token), sell.percent);
  }

  async #swap(
    request: SwapRequest,
    memo: <T>(action: () => T) => Promise<T>,
    approve: (request: ApproveRequest) => Promise<TxHash>,
    send: Send,
  ): Promise<SwapResult> {
    const { wallet, spend, chain, confirmations } = request;
    const received = await memo(() => this.#quoteSwap(request));
    const evm = familyOfChain(chain) === "evm";
    if (evm && spend.token.address !== "native") {
      await approve({
        owner: wallet,
        spender: SIMULATED_ROUTER,
        amount: spend,
        chain,
        confirmations,
      });
    }
    const summary = `Swap ${formatAmount(spend)} for ${formatAmount(received)}`;
    const tx = await send(wallet, chain, GAS.swap, confirmations, summary, () => {
      if (evm && spend.token.address !== "native") {
        this.#spendAllowance(wallet.address, spend);
      }
      this.#debit(wallet.address, spend);
      this.#credit(wallet.address, received);
      this.#made.traded(spend, received);
    });
    return { tx, received };
  }

  /** What a swap returns after fees and token taxes. Throws if it would fail. */
  #quoteSwap(request: SwapRequest): Amount {
    const { spend, receive, chain } = request;
    assertOnChain(spend.token, chain);
    assertOnChain(receive, chain);
    if (isSameToken(spend.token, receive)) {
      throw new HiloError("node-failed", `Cannot swap ${receive.symbol} for itself.`);
    }
    this.#made.requireTradable(spend.token);
    this.#made.requireTradable(receive);
    const selling = this.#safetyOf(spend.token);
    if (!selling.sellable) {
      throw new HiloError(
        "node-failed",
        `Simulation reverted: ${spend.token.symbol} cannot be sold (possible honeypot).`,
      );
    }
    const quote = this.#convert(spend, receive);
    const feePaid = amountOf((quote.raw * (10_000n - POOL_FEE_BPS)) / 10_000n, receive);
    const received = [selling.sellTaxPct, this.#safetyOf(receive).buyTaxPct].reduce(
      (amount, taxPct) => subtractAmounts(amount, percentOf(amount, taxPct)),
      feePaid,
    );
    const minimum = subtractAmounts(feePaid, percentOf(feePaid, request.slippagePct));
    if (received.raw < minimum.raw) {
      throw new HiloError(
        "slippage",
        `The swap would return ${formatAmount(received)}, less than the minimum of ${formatAmount(minimum)}. Raise the slippage or skip this token.`,
      );
    }

    return received;
  }

  #submit(
    step: StepHandle,
    request: {
      readonly from: WalletRef;
      readonly chain: ChainRef;
      readonly gas: bigint;
      readonly summary: string;
      readonly apply: () => void;
      readonly createsTokenAccount: boolean;
    },
  ): TxHash {
    const { from, chain, gas, summary } = request;
    const solana = chain.family === "solana";
    const native = nativeToken(chain.key);
    const fee = solana
      ? amountOf(
          SOLANA_FEE_LAMPORTS +
            SOLANA_PRIORITY_LAMPORTS +
            (request.createsTokenAccount ? SOLANA_TOKEN_ACCOUNT_RENT : 0n),
          native,
        )
      : amountOf(gas * GAS_PRICE, native);
    const snapshot = new Map(this.#balances);
    const allowances = new Map(this.#allowances);
    try {
      this.#debit(from.address, fee);
      request.apply();
    } catch (error) {
      restore(this.#balances, snapshot);
      restore(this.#allowances, allowances);
      throw error;
    }
    this.#txCount += 1;
    const seed = `tx:${step.runId}:${step.stepKey}:${String(this.#txCount)}`;
    const tx: TxHash =
      chain.family === "solana"
        ? { family: "solana", chain: chain.key, hash: fakeBase58(seed, 64) }
        : { family: "evm", chainId: chain.chainId, hash: `0x${fakeHex(seed, 64)}` };
    step.emit({ type: "tx:submitted", tx, summary });
    return tx;
  }

  /**
   * Remove Wallet in simulation: the same rules on the simulated balances, and it is gone only from
   * this simulation. Nothing in Hilo changes.
   */
  #remove(wallet: WalletRef): { removed: boolean; reason: string } {
    if (this.#removed.has(wallet.id)) {
      return { removed: true, reason: `${wallet.label} was already removed in this simulation.` };
    }
    const prefix = `${normalized(wallet.address)}:`;
    const holds = [...this.#balances].some(([key, raw]) => key.startsWith(prefix) && raw > 0n);
    if (holds) {
      return {
        removed: false,
        reason: `${wallet.label} still holds coins or tokens in this simulation, so it stays.`,
      };
    }
    const sameFamily = this.#wallets.filter(
      ({ id, family }) => family === wallet.family && !this.#removed.has(id),
    );
    if (sameFamily.length <= 1) {
      return {
        removed: false,
        reason: `${wallet.label} is the last ${wallet.family === "solana" ? "Solana" : "EVM"} wallet, so it stays.`,
      };
    }
    this.#removed.add(wallet.id);
    return { removed: true, reason: `Removed ${wallet.label} in this simulation only.` };
  }

  #addWallet(label: string, family: ChainFamily = "evm"): WalletRef {
    const id = `w${String(this.#wallets.length)}`;
    const wallet: WalletRef =
      family === "solana"
        ? { family, id, label, address: fakeBase58(`wallet:${id}`, 32) as SolanaAddress }
        : { family, id, label, address: `0x${fakeHex(`wallet:${id}`, 40)}` };
    this.#wallets.push(wallet);
    return wallet;
  }

  #tokenInfo(chain: ChainRef, address: "native" | AnyAddress): TokenRef {
    if (address === "native") {
      return nativeToken(chain.key);
    }
    if ((chain.family === "solana") !== !address.startsWith("0x")) {
      throw new HiloError(
        "node-failed",
        `${address} is not a ${chain.family === "solana" ? "Solana" : "EVM"} token address, but the block uses ${chain.key}.`,
      );
    }
    const unknown: TokenRef =
      chain.family === "solana"
        ? {
            family: "solana",
            chain: chain.key,
            address: address as SolanaAddress,
            symbol: `SIM-${address.slice(0, 4).toUpperCase()}`,
            decimals: 6,
            program: "token",
          }
        : {
            family: "evm",
            chainId: chain.chainId,
            address: address as Address,
            symbol: `SIM-${address.slice(2, 6).toUpperCase()}`,
            decimals: 18,
          };
    const stable = STABLECOINS[chain.key as ChainKey];
    return (
      this.#tokens.get(tokenKey(unknown)) ??
      (stable !== undefined && tokenKey(stable) === tokenKey(unknown) ? stable : unknown)
    );
  }

  /** On Solana, a token is received into an account the sender creates the first time. */
  #needsTokenAccount(owner: AnyAddress, token: TokenRef): boolean {
    return (
      token.family === "solana" &&
      token.address !== "native" &&
      !this.#balances.has(accountKey(owner, token))
    );
  }

  #safetyOf(token: TokenRef): SafetyReport {
    return this.#safety.get(tokenKey(token)) ?? SAFE;
  }

  /** Price in USD base units. Unknown tokens cost 1 USD. */
  #price(token: TokenRef): bigint {
    const usdCents =
      token.address !== "native" ? 100n : (COIN_USD_CENTS.get(token.symbol) ?? COIN_DEFAULT_CENTS);
    return this.#prices.get(tokenKey(token)) ?? usdCents * 10n ** BigInt(USD_DECIMALS - 2);
  }

  #convert(amount: Amount, to: TokenRef): Amount {
    const value = amount.raw * this.#price(amount.token) * 10n ** BigInt(to.decimals);
    return amountOf(value / (this.#price(to) * 10n ** BigInt(amount.decimals)), to);
  }

  #spendAllowance(owner: AnyAddress, amount: Amount): void {
    const key = allowanceKey(owner, SIMULATED_ROUTER, amount.token);
    const left = (this.#allowances.get(key) ?? 0n) - amount.raw;
    if (left < 0n) {
      throw new HiloError(
        "insufficient-allowance",
        `The swap is not approved to spend ${formatAmount(amount)}.`,
      );
    }
    this.#allowances.set(key, left);
  }

  #move(from: AnyAddress, to: AnyAddress, amount: Amount): void {
    this.#debit(from, amount);
    this.#credit(to, amount);
  }

  #credit(owner: AnyAddress, amount: Amount): void {
    this.#remember(amount.token);
    const key = accountKey(owner, amount.token);
    this.#balances.set(key, (this.#balances.get(key) ?? 0n) + amount.raw);
  }

  #debit(owner: AnyAddress, amount: Amount): void {
    const available = this.balance(owner, amount.token);
    if (available.raw < amount.raw) {
      throw new HiloError(
        "insufficient-funds",
        `The wallet holds ${formatAmount(available)}, but ${formatAmount(amount)} is needed.`,
      );
    }
    this.setBalance(owner, subtractAmounts(available, amount));
  }
}

function bundleKey(runId: string, key: string): string {
  return `bundle:${runId}:${key}`;
}

function restore(target: Map<string, bigint>, source: ReadonlyMap<string, bigint>): void {
  target.clear();
  for (const [key, value] of source) {
    target.set(key, value);
  }
}

/** A percentage of an amount, rounded down. 100 is all of it. */
export function shareOf(amount: Amount, percent: number): Amount {
  return amountOf((amount.raw * BigInt(Math.round(percent * 100))) / 10_000n, amount.token);
}

function percentOf(amount: Amount, pct: number): Amount {
  const scaled = multiplyAmount(amount, pct);
  return amountOf(scaled.raw / 100n, amount.token);
}

/** EVM addresses are case-insensitive hex; Solana's base58 is case-sensitive. */
function normalized(address: AnyAddress): string {
  return address.startsWith("0x") ? address.toLowerCase() : address;
}

function accountKey(owner: AnyAddress, token: TokenRef): string {
  return `${normalized(owner)}:${tokenKey(token)}`;
}

function allowanceKey(owner: AnyAddress, spender: AnyAddress, token: TokenRef): string {
  return `${normalized(spender)}:${accountKey(owner, token)}`;
}

function assertOnChain(token: TokenRef, chain: ChainRef): void {
  const tokenChain = chainKeyOf(token);
  if (tokenChain !== chain.key) {
    throw new HiloError(
      "node-failed",
      `${token.symbol} is on network ${tokenChain}, but the block uses ${chain.key}.`,
    );
  }
}

function assertWalletOnChain(wallet: WalletRef, chain: ChainRef): void {
  if ((wallet.family ?? "evm") !== familyOfChain(chain)) {
    throw new HiloError(
      "node-failed",
      `${wallet.label} is ${wallet.family === "solana" ? "a Solana" : "an EVM"} wallet, but the block uses ${chain.key}. Choose a wallet of that network's family.`,
    );
  }
}

function describeTransfer(request: TransferRequest): string {
  return `Transfer ${formatAmount(request.amount)} from ${request.from.label} to ${request.to}`;
}
