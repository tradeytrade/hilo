import type {
  Address,
  Amount,
  AnyAddress,
  ChainFamily,
  ChainRef,
  Json,
  TokenRef,
  TxHash,
  TypedValue,
  WalletRef,
} from "@hilo/graph";
import type { Clock } from "./clock";
import type { LogLevel, StepEvent } from "./events";
import { HiloError } from "./errors";
import type { ExecutionMode } from "./modes";

/** What Remove Wallet did: removed, or why not, in words to show as they are (ADR-0025). */
export interface WalletRemoval {
  readonly removed: boolean;
  readonly reason: string;
}

export interface WalletCapability {
  list(): Promise<readonly WalletRef[]>;
  get(id: string): Promise<WalletRef>;
  /** Derives the next wallet of a family. Repeating the same step returns the same wallet. */
  create(label: string, family: ChainFamily): Promise<WalletRef>;
  balanceOf(owner: AnyAddress, token: TokenRef): Promise<Amount>;
  /**
   * Removes a wallet from Hilo when it holds nothing on any network and nothing else needs it
   * (ADR-0025). It can be restored: the seed still derives it. Repeating it changes nothing.
   */
  remove(wallet: WalletRef): Promise<WalletRemoval>;
}

export interface TransferRequest {
  readonly from: WalletRef;
  /** An address of the chain's family. On Solana, the owner (its token account is derived). */
  readonly to: AnyAddress;
  readonly amount: Amount;
  readonly chain: ChainRef;
  readonly confirmations: number;
}

export interface ApproveRequest {
  readonly owner: WalletRef;
  /** EVM only: Solana has no allowances. */
  readonly spender: Address;
  readonly amount: Amount;
  readonly chain: ChainRef;
  readonly confirmations: number;
}

export interface ChainCapability {
  tokenInfo(chain: ChainRef, address: "native" | AnyAddress): Promise<TokenRef>;
  transfer(request: TransferRequest): Promise<TxHash>;
  approve(request: ApproveRequest): Promise<TxHash>;
}

export interface SwapRequest {
  readonly wallet: WalletRef;
  /** Exact amount to spend. */
  readonly spend: Amount;
  readonly receive: TokenRef;
  readonly chain: ChainRef;
  readonly slippagePct: number;
  readonly deadlineSeconds: number;
  readonly confirmations: number;
}

export interface SwapResult {
  readonly tx: TxHash;
  readonly received: Amount;
}

/** One sale of a batch: an exact amount, or a share of what the wallet holds when it is sold. */
export interface Sale {
  readonly token: TokenRef;
  readonly sell: { readonly amount: Amount } | { readonly percent: number };
}

export interface SellBatchRequest {
  readonly wallet: WalletRef;
  readonly sales: readonly Sale[];
  readonly receive: TokenRef;
  readonly chain: ChainRef;
  readonly slippagePct: number;
  readonly deadlineSeconds: number;
  readonly confirmations: number;
  /** Leave the rest unsold after a failure. */
  readonly stopOnFailure: boolean;
}

/** `skipped`: the wallet holds none of it, or an earlier sale failed and the batch stopped. */
export type SaleOutcome =
  | ({ readonly status: "sold" } & SwapResult)
  | { readonly status: "failed"; readonly reason: string }
  | { readonly status: "skipped" };

export interface DexCapability {
  /**
   * Sells several tokens, each in a transaction of its own, and says what became of each, in order.
   * Throws only when the batch as a whole cannot go on, for example when the user declines it.
   */
  sellBatch(request: SellBatchRequest): Promise<readonly SaleOutcome[]>;
  /** Approves the exact spend if needed, then swaps. */
  swap(request: SwapRequest): Promise<SwapResult>;
  /** What one whole `token` is worth, in `quote`, and where that came from. */
  price(token: TokenRef, quote: TokenRef): Promise<Price>;
}

/** A price and its source, shown to the user: "Pyth", "pool", "bonding curve", "Jupiter"… */
export interface Price {
  readonly amount: Amount;
  /** Where it came from, in words. With a second source: "bonding curve + Pyth". */
  readonly source: string;
  /** How old the newest input is, in seconds, when the source says. */
  readonly ageSeconds?: number;
}

/** Powers someone can hold over a token, until they are given up for good. */
export const TOKEN_AUTHORITIES = ["mint", "freeze", "metadata"] as const;
export type TokenAuthority = (typeof TOKEN_AUTHORITIES)[number];

export interface NativeTokenOptions {
  readonly provider: "native";
  /** Token-2022 keeps the name in the mint itself; the classic program needs Metaplex for it. */
  readonly standard: "token-2022" | "token";
  readonly decimals: number;
  /** Whole tokens as decimal text, all minted to the creator's wallet. */
  readonly supply: string;
  /** Authorities the token is created without. */
  readonly revoke: readonly TokenAuthority[];
}

/** A token on pump.fun's bonding curve: 1 billion of them, 6 decimals, no authorities. */
export interface PumpTokenOptions {
  readonly provider: "pumpfun";
  /** SOL the creator spends on the new token, in the same transaction. */
  readonly firstBuy: Amount | undefined;
}

/** A token on a Meteora Dynamic Bonding Curve. */
export interface MeteoraTokenOptions {
  readonly provider: "meteora";
  readonly firstBuy: Amount | undefined;
  /** An existing configuration account. Empty: Hilo's simple one, made once and reused. */
  readonly config: string;
  /** SOL the curve takes before the token graduates, for Hilo's own configuration. */
  readonly graduateAt: string;
}

export interface CreateTokenRequest {
  readonly wallet: WalletRef;
  readonly chain: ChainRef;
  readonly name: string;
  readonly symbol: string;
  readonly description: string;
  /** An image stored by the runner (its file name), or empty. */
  readonly image: string;
  /** A metadata file hosted elsewhere, used instead of the description and image. Or empty. */
  readonly uri: string;
  readonly options: NativeTokenOptions | PumpTokenOptions | MeteoraTokenOptions;
  readonly confirmations: number;
}

export interface CreatedToken {
  readonly tx: TxHash;
  readonly token: TokenRef;
  /** What the creator holds of it after the creation. */
  readonly received: Amount;
}

export interface MintToRequest {
  /** Holds the mint authority. */
  readonly wallet: WalletRef;
  readonly to: AnyAddress;
  readonly amount: Amount;
  readonly chain: ChainRef;
  readonly confirmations: number;
}

/** Where a token stands with the launchpad it came from. */
export interface TokenStatus {
  /** The launchpad's name, or empty for a token of none that Hilo knows. */
  readonly launchpad: string;
  /**
   * `curve`: it trades on its launchpad. `graduating`: the curve sold out and it trades nowhere
   * until it moves. `graduated`: it trades on an exchange.
   */
  readonly phase: "none" | "curve" | "graduating" | "graduated";
  /** How far along the curve it is, 0 to 100. */
  readonly progressPct: number;
}

/** Why there is no list of holdings on EVM: no node can answer it. */
export const NO_EVM_HOLDINGS =
  "An EVM network cannot list every token of a wallet. Use a Token List with the ones you want.";

/** A token in a wallet. */
export interface Holding {
  readonly amount: Amount;
  /** Its issuer froze the account: it cannot be moved. */
  readonly frozen: boolean;
  /** There is only one of it, as with an NFT. */
  readonly collectible: boolean;
}

export interface GraduateRequest {
  /** Pays the network fee. Any wallet can do it. */
  readonly wallet: WalletRef;
  readonly token: TokenRef;
  readonly chain: ChainRef;
  readonly confirmations: number;
}

export interface RevokeAuthorityRequest {
  /** Holds the authorities. */
  readonly wallet: WalletRef;
  readonly token: TokenRef;
  readonly authorities: readonly TokenAuthority[];
  readonly chain: ChainRef;
  readonly confirmations: number;
}

/** Making and managing tokens (Solana only, ADR-0023). */
export interface TokensCapability {
  create(request: CreateTokenRequest): Promise<CreatedToken>;
  mintTo(request: MintToRequest): Promise<TxHash>;
  revokeAuthority(request: RevokeAuthorityRequest): Promise<TxHash>;
  status(token: TokenRef): Promise<TokenStatus>;
  /** Every token of a wallet, without SOL itself. */
  holdings(owner: AnyAddress, chain: ChainRef): Promise<readonly Holding[]>;
  /** Moves a token whose curve sold out to its exchange. */
  graduate(request: GraduateRequest): Promise<TxHash>;
}

export interface SafetyReport {
  /** 0 (looks safe) to 100 (do not touch). For information: it does not decide Yes or No. */
  readonly riskScore: number;
  readonly sellable: boolean;
  readonly buyTaxPct: number;
  readonly sellTaxPct: number;
  /**
   * What makes buying unsafe whatever the settings: it cannot be bought or sold, or its pool holds
   * almost nothing. Taxes are judged by the Token Safety Check block against its own limit.
   */
  readonly blocking: readonly string[];
  /**
   * Powers someone holds over the token: an owner, an upgradeable proxy, mint, pause, blacklist or
   * fee changes. Typical of regulated stablecoins (USDC, USDT); they block only if the block says so.
   */
  readonly adminControls: readonly string[];
  /** Worth knowing, never blocking: a thin pool. */
  readonly warnings: readonly string[];
}

export interface SafetyCapability {
  checkToken(token: TokenRef): Promise<SafetyReport>;
}

export interface ConfirmRequest {
  readonly title: string;
  readonly details: Readonly<Record<string, string>>;
}

export interface ConfirmCapability {
  /** Asks the user. Resolves to false when they decline. */
  request(request: ConfirmRequest): Promise<boolean>;
}

export interface NotifyCapability {
  send(message: string): Promise<void>;
}

export interface BundleRequest {
  /** Paid by the wallet of the last transaction. */
  readonly tip: Amount;
  /** How often it may be signed and sent in all, if it does not land. */
  readonly tries: number;
  readonly confirmations: number;
}

export type BundleResult =
  | { readonly landed: true; readonly count: number }
  | { readonly landed: false; readonly count: number; readonly reason: string };

export interface BundleCapability {
  /** Sends what the block's body collected, all or nothing, and waits for it. */
  send(request: BundleRequest): Promise<BundleResult>;
}

/** What the host (simulation, runner) provides for one step. */
export interface HostCapabilities {
  readonly wallets: WalletCapability;
  readonly chain: ChainCapability;
  readonly dex: DexCapability;
  readonly tokens: TokensCapability;
  readonly safety: SafetyCapability;
  readonly confirm: ConfirmCapability;
  readonly notify: NotifyCapability;
  readonly bundle: BundleCapability;
}

/** The step a host serves. Lets it tie transactions to a step key, emit events and be stopped. */
export interface StepHandle {
  readonly runId: string;
  readonly nodeId: string;
  readonly stepKey: string;
  readonly mode: ExecutionMode;
  readonly signal: AbortSignal;
  /** Set inside a Bundle: writes are collected for it, or read back once it landed. */
  readonly bundle?: BundlePart;
  emit(event: StepEvent): void;
  /**
   * Must be called right before anything irreversible leaves the machine. Throws if the run was
   * stopped, and from then on the engine never retries this step by itself.
   */
  beginIrreversible(): void;
}

export interface BundlePart {
  /** The step key of the Bundle block. */
  readonly key: string;
  readonly phase: "collect" | "replay";
}

/** What a host does around the collecting pass of a Bundle. */
export interface BundleHost {
  /** Whether this bundle was already signed, so it has to be finished and not collected again. */
  signed(runId: string, key: string): boolean;
  begin(runId: string, key: string): void;
  /** The bundle is over, or never came to be: forget it, with the keys of any new accounts. */
  end(runId: string, key: string): void;
}

export interface CapabilityHost {
  readonly clock: Clock;
  readonly bundles: BundleHost;
  forStep(step: StepHandle): HostCapabilities;
}

/** Variables shared by the steps of one run. */
export interface VariableStore {
  get(name: string): TypedValue | undefined;
  set(name: string, value: TypedValue): void;
}

/** Everything a node can do. Nodes get nothing else. */
export interface ExecutionContext extends HostCapabilities {
  readonly run: {
    readonly id: string;
    readonly mode: ExecutionMode;
    readonly scriptId: string;
    readonly stepKey: string;
  };
  readonly defaults: { readonly chain: ChainRef };
  readonly signal: AbortSignal;
  readonly clock: Clock;
  readonly vars: VariableStore;
  log(level: LogLevel, message: string, data?: Readonly<Record<string, Json>>): void;
}

export const MAX_BUNDLE = 5;
export const NO_EVM_BUNDLES =
  "Only Solana transactions can go in a Bundle. Take the EVM blocks out of it.";

/** Throws unless transactions on these networks, in order, can be one bundle. */
export function assertBundle(chains: readonly string[]): void {
  if (chains.length === 0) {
    throw new HiloError(
      "bad-value",
      "This Bundle is empty: connect blocks that send something to its Transactions output.",
    );
  }
  if (chains.length > MAX_BUNDLE) {
    throw new HiloError(
      "bad-value",
      `A Bundle holds at most ${String(MAX_BUNDLE)} transactions, and this one has ${String(chains.length)}. Nothing was sent.`,
    );
  }
  if (new Set(chains).size > 1) {
    throw new HiloError("bad-value", "Every transaction of a Bundle must be on the same network.");
  }
}
