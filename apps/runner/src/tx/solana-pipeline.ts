import {
  assertBundle,
  endsBatch,
  HiloError,
  type BundleResult,
  type KillSwitch,
} from "@hilo/engine";
import {
  findChain,
  formatAmount,
  nativeToken,
  type SolanaAddress,
  type SolanaChainKey,
  type VaultKind,
} from "@hilo/graph";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createNoopSigner,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  getTransactionSize,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type AddressesByLookupTableAddress,
  type Instruction,
} from "@solana/kit";
import {
  COMPUTE_BUDGET_PROGRAM_ADDRESS,
  getSetComputeUnitLimitInstruction,
  getSetComputeUnitPriceInstruction,
} from "@solana-program/compute-budget";
import { getTransferSolInstruction } from "@solana-program/system";
import type { Vaults } from "../keystore/vaults";
import type { RuleGate, SolanaAsk } from "../policies/rule-gate";
import type { Permit } from "../policies/rules";
import type { Grants } from "../schedules/grants";
import type { Authorization } from "./authorization";
import type { ConfirmationBroker } from "./confirmations";
import { KeyedQueue } from "./keyed-queue";
import { networkRefusal, type MainnetGate } from "./mainnet-rules";
import { Patience } from "./patience";
import type { SpendingLimits } from "./limits";
import {
  PreflightError,
  keepingOutcome,
  ruleStopped,
  sayRule,
  sleep,
  vaultRefusal,
  withRule,
  type Origin,
  type Stage,
  type TxStatus,
} from "./pipeline";
import { solanaApprovalDigest } from "./solana-message";
import {
  SolanaRefusedError,
  type RecentBlockhash,
  type SolanaSimulation,
  type SolanaStatus,
  type SolanaTxChain,
  type WalletChanges,
} from "./solana-tx-chain";
import {
  solanaTx,
  type NewSolanaTx,
  type SolanaTxRow,
  type Spend,
  type TxPurpose,
  type TxState,
  type TxStore,
  type TxSummary,
} from "./tx-store";

export interface SolanaWalletOfIntent {
  readonly id: string;
  readonly index: number;
  readonly address: SolanaAddress;
  readonly label: string;
  /** The seed it comes from: it signs only for that vault's networks (ADR-0028). */
  readonly vault: VaultKind;
}

/** One Solana write, as a capability wants it. */
export interface SolanaWriteIntent {
  readonly purpose: TxPurpose;
  readonly chainKey: SolanaChainKey;
  readonly wallet: SolanaWalletOfIntent;
  /** Who receives, for the history. */
  readonly to: string;
  /** Without compute-budget instructions: the pipeline adds its own. */
  readonly instructions: readonly Instruction[];
  readonly lookupTables?: AddressesByLookupTableAddress;
  /** An account this transaction creates, whose key the keystore holds (see `sendCreating`). */
  readonly newAccount?: SolanaAddress;
  /** What leaves the wallet, by mint or `native`. The simulation must not show more. */
  readonly spends: readonly Spend[];
  /** The most SOL it may deposit to open accounts, in lamports. Counted as a SOL spend. */
  readonly rent?: bigint;
  /** The least that must arrive, net: the simulation must show it, like the spends. */
  readonly receives?: Spend;
  readonly title: string;
  readonly lines: readonly (readonly [string, string])[];
  /** "0.5 SOL" for a spend; also words the balance changes in the dialog. */
  readonly describe: (spend: Spend) => string;
  readonly meta?: Readonly<Record<string, string>>;
}

/** What identifies a step's transaction, known before anything is built. */
export type SolanaTarget = Pick<SolanaWriteIntent, "purpose" | "chainKey" | "wallet"> & {
  /** Left out when only building it decides the program, as with a trade's route. */
  readonly to?: string;
};

export interface SolanaSettled {
  readonly tx: SolanaTxRow;
  /** What it changed in the wallet, as the chain recorded it. */
  readonly changes: WalletChanges;
}

/** What a creation adds to its target, once the new address is known. */
export type SolanaCreation = Omit<SolanaWriteIntent, keyof SolanaTarget | "newAccount"> & {
  /** What the dialog calls the new account. "New address" unless given. */
  readonly accountLabel?: string;
};

/** What a simulation needs to know of a write. */
export type SolanaDraft = Pick<
  SolanaWriteIntent,
  "chainKey" | "wallet" | "instructions" | "lookupTables"
>;

/** The instructions do not fit in one transaction. */
export class TooLargeError extends PreflightError {
  /** Bytes over the limit. */
  readonly excess: number;

  constructor(size: number) {
    super(
      "validate",
      "rejected",
      `This transaction is too large for Solana (${String(size)} bytes of at most ${String(MAX_BYTES)}). Nothing was sent.`,
    );
    this.excess = size - MAX_BYTES;
  }
}

export interface SolanaPipelineOptions extends MainnetGate {
  readonly vaults: Vaults;
  readonly store: TxStore;
  readonly limits: SpendingLimits;
  readonly broker: ConfirmationBroker;
  readonly chain: SolanaTxChain;
  readonly killSwitch: KillSwitch;
  readonly pollMs?: number;
  readonly onChange?: (id: string) => void;
  readonly grants?: Grants;
  readonly rules?: RuleGate;
}

/** One transaction of a batch. `build` runs only if the step did not send it before. */
export interface SolanaBatchItem {
  readonly target: SolanaTarget;
  readonly origin: Origin;
  /** Undefined leaves it out, which is not a failure. */
  readonly build: () => Promise<SolanaWriteIntent | undefined>;
}

export interface SolanaBatchOptions {
  readonly runId: string | undefined;
  readonly signal: AbortSignal | undefined;
  readonly stopOnFailure: boolean;
  /** What the one dialog says: `ready` are the positions of the items it approves. */
  readonly dialog: (
    ready: readonly number[],
    outcomes: readonly SolanaBatchOutcome[],
  ) => Pick<SolanaWriteIntent, "title" | "lines" | "describe">;
}

export type SolanaBatchOutcome =
  | { readonly status: "sent"; readonly settled: SolanaSettled }
  | { readonly status: "failed"; readonly error: unknown }
  | { readonly status: "skipped" };

/** A write waiting for the rest of its bundle. */
interface Collected {
  readonly prepared: Prepared;
  readonly origin: Origin;
}

export interface BundleToSend {
  /** The step key of the Bundle block. */
  readonly key: string;
  readonly tip: bigint;
  readonly tipAccount: SolanaAddress;
  readonly tries: number;
}

/** What a write is signed with, and the rule it is charged to, if one covered it. */
interface Approved {
  readonly authorization: Authorization;
  readonly permit: Permit | undefined;
}

/** A write ready to be approved and signed. */
interface Prepared {
  readonly intent: SolanaWriteIntent;
  readonly units: bigint;
  readonly price: bigint;
  readonly changes: WalletChanges;
  readonly digest: string;
}

type Waiting = Pick<Origin, "confirmations" | "signal" | "report">;

const MAX_UNITS = 1_400_000n;
/** The network's limit for a v0 transaction. */
const MAX_BYTES = 1_232;
const MICRO = 1_000_000n;
/** A spike in recent fees never makes Hilo offer more than 0.005 SOL of priority fee. */
const MAX_PRIORITY_FEE = 5_000_000n;
/** Looks in a row that must find nothing, after expiry, before a transaction counts as dead. */
const EXPIRED_AFTER_LOOKS = 3;
/** Where the journal keeps the address of a created account. */
const NEW_ACCOUNT = "newAccount";
/** Stands for a signature while a bundle is collected: 64 zero bytes, which nothing can have. */
const NOT_SENT = "1".repeat(64);
/** How often the same bytes are sent again while they can still land. */
const RESEND_MS = 2_000;

/** The transaction's blockhash passed without it landing: it can never land. */
class ExpiredError extends HiloError {
  constructor() {
    super(
      "node-failed",
      "The network did not include this transaction before it expired. It can never land now, and nothing left the wallet. Run it again.",
    );
  }
}

/** The 75th percentile of recent fees, capped for a transaction of `units`. */
export function priorityPrice(recent: readonly bigint[], units: bigint): bigint {
  const sorted = [...recent].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const price = sorted[Math.floor((sorted.length - 1) * 0.75)] ?? 0n;
  const cap = (MAX_PRIORITY_FEE * MICRO) / units;
  return price < cap ? price : cap;
}

/** What a transaction counts toward the limits: its spends and the rent, summed per token. */
function counted(intent: SolanaWriteIntent): Spend[] {
  const totals = new Map<string, bigint>();
  for (const { token, amount } of [
    ...intent.spends,
    { token: "native", amount: intent.rent ?? 0n },
  ]) {
    totals.set(token, (totals.get(token) ?? 0n) + amount);
  }
  return [...totals]
    .map(([token, amount]) => ({ token, amount }))
    .filter(({ amount }) => amount > 0n);
}

/** What a grant counts toward its SOL total only: the network fee and the rent. */
function costsOf(intent: SolanaWriteIntent, changes: WalletChanges): bigint {
  return changes.fee + (intent.rent ?? 0n);
}

function askOf({ intent, changes }: Prepared): SolanaAsk {
  return { intent, costs: costsOf(intent, changes) };
}

function sol(chainKey: SolanaChainKey, lamports: bigint): string {
  const token = nativeToken(chainKey);
  return formatAmount({ raw: lamports, decimals: token.decimals, token });
}

function writableAccounts(intent: SolanaWriteIntent): string[] {
  const accounts = intent.instructions
    .flatMap((instruction) => instruction.accounts ?? [])
    .filter(({ role }) => role === AccountRole.WRITABLE || role === AccountRole.WRITABLE_SIGNER)
    .map((account): string => account.address);
  return [...new Set<string>([intent.wallet.address, ...accounts])];
}

function unsettled(tx: SolanaTxRow): boolean {
  return tx.state === "signed" || tx.state === "broadcast" || tx.state === "stopping";
}

/**
 * The only way a Solana transaction leaves Hilo (ADR-0022 §4). Same stages and guards as the EVM
 * pipeline; what differs is ordering (a blockhash that expires, not a nonce) and simulation, which
 * reports the wallet's real balance changes and so checks what the step declared.
 */
export class SolanaPipeline {
  readonly #o: SolanaPipelineOptions;
  readonly #queue = new KeyedQueue();
  readonly #observers = new Set<(stage: Stage) => void>();
  /** The blockhash last signed for a digest: the same message twice would be one transaction. */
  readonly #signed = new Map<string, string>();

  constructor(options: SolanaPipelineOptions) {
    this.#o = options;
  }

  /** Calls `observer` as each stage starts (tests, diagnostics). Returns how to stop. */
  observe(observer: (stage: Stage) => void): () => void {
    this.#observers.add(observer);
    return () => this.#observers.delete(observer);
  }

  /**
   * Sends a transaction that creates an account (ADR-0023 §3). A resumed step first finishes what
   * it signed, which is in the journal with both signatures; only without that is a key made. It
   * lives until the transaction is signed, and is wiped whatever happens.
   */
  async sendCreating(
    target: Required<SolanaTarget>,
    origin: Origin,
    build: (account: SolanaAddress) => Promise<SolanaCreation>,
  ): Promise<SolanaSettled & { readonly account: SolanaAddress }> {
    const settled =
      (await this.resume(target, origin)) ?? (await this.#create(target, origin, build));
    const account = settled.tx.summary.meta?.[NEW_ACCOUNT];
    if (account === undefined) {
      throw new HiloError("node-failed", "The journal does not say which account was created.");
    }
    return { ...settled, account: account as SolanaAddress };
  }

  async #create(
    target: Required<SolanaTarget>,
    origin: Origin,
    build: (account: SolanaAddress) => Promise<SolanaCreation>,
  ): Promise<SolanaSettled> {
    const keystore = this.#o.vaults.forChain(target.chainKey);
    const account = keystore.newAccount();
    try {
      const { accountLabel = "New address", ...creation } = await build(account);
      return await this.send(
        {
          ...target,
          ...creation,
          newAccount: account,
          // Shown and journaled here, so no creation can forget its address.
          lines: [...creation.lines, [accountLabel, account]],
          meta: { ...creation.meta, [NEW_ACCOUNT]: account },
        },
        origin,
      );
    } catch (error) {
      keystore.dropNewAccount(account);
      throw error;
    } finally {
      // A bundle signs later: its key is wiped when the bundle ends.
      if (origin.bundle === undefined) {
        keystore.dropNewAccount(account);
      }
    }
  }

  /**
   * What these instructions would do to the wallet now. Nothing is signed. Launchpad trades are
   * quoted this way, fees included (ADR-0023, spike results).
   */
  async preview(draft: SolanaDraft): Promise<WalletChanges> {
    const recent = await this.#o.chain.latestBlockhash(draft.chainKey);
    const { wire } = this.#compile(draft, recent, MAX_UNITS, 0n);
    return (await this.#simulate(draft, wire, true)).changes;
  }

  async send(intent: SolanaWriteIntent, origin: Origin): Promise<SolanaSettled> {
    const sent = await this.resume(intent, origin);
    if (sent !== undefined) {
      return sent;
    }
    const prepared = await this.#prepare(intent);
    if (origin.bundle?.phase === "collect") {
      return this.#collect(prepared, origin);
    }
    this.#trace("limits");
    const stepUp = this.#limits(intent);
    this.#trace("confirm");
    const grantId = this.#o.grants?.grantIdOf(origin.runId);
    const { authorization, permit } =
      grantId === undefined
        ? await this.#attended(prepared, stepUp, origin)
        : await this.#unattended(prepared, grantId, origin.runId);
    const row = await this.#signAndSend(prepared, authorization, origin, permit);
    return this.settle(row.id, origin);
  }

  /** Someone may be there: one of the owner's rules covers it, or the dialog asks. */
  async #attended(
    prepared: Prepared,
    stepUp: string | undefined,
    { runId, signal }: Origin,
  ): Promise<Approved> {
    const { intent, changes, digest } = prepared;
    const above = this.#limits(intent, [], true) !== undefined;
    const asked = await this.#o.rules?.solana(runId, [askOf(prepared)], above);
    if (asked?.permit !== undefined) {
      const { permit } = asked;
      return { authorization: this.#o.broker.authorizePolicy(digest, permit.id), permit };
    }
    const authorization = await this.#o.broker.authorize({
      runId,
      chain: intent.chainKey,
      title: intent.title,
      lines: [
        ...intent.lines,
        ...this.#changeLines(intent.describe, changes),
        ["Network fee", sol(intent.chainKey, changes.fee)],
        ...this.#sentThrough(intent.chainKey),
        ["Simulation", "Succeeded"],
        ...(asked?.note === undefined ? [] : [["Auto-signing", asked.note] as const]),
      ],
      digest,
      stepUp,
      signal,
    });
    if (authorization === undefined) {
      throw new PreflightError("confirm", "rejected", "Not approved, so nothing was sent.");
    }
    return { authorization, permit: undefined };
  }

  /** Nobody is there to ask: the run's grant covers it, or a rule does, or it is refused. */
  async #unattended(
    prepared: Prepared,
    grantId: string,
    runId: string | undefined,
    inside?: "batch-sell",
  ): Promise<Approved> {
    const { intent, changes, digest } = prepared;
    const above = this.#limits(intent, [], true);
    const refusal =
      above === undefined
        ? await this.#o.grants?.solanaRefusal(grantId, intent, costsOf(intent, changes))
        : `${above} A scheduled run cannot ask for your vault password, so nothing was sent. Raise the limit or run the script yourself.`;
    if (refusal === undefined) {
      const authorization = this.#o.broker.authorizeGranted(digest, grantId);
      return { authorization, permit: undefined };
    }
    const asked = await this.#o.rules?.solana(
      runId,
      [askOf(prepared)],
      above !== undefined,
      inside,
    );
    if (asked?.permit === undefined) {
      throw new PreflightError(above === undefined ? "confirm" : "limits", "rejected", refusal);
    }
    const { permit } = asked;
    return { authorization: this.#o.broker.authorizePolicy(digest, permit.id), permit };
  }

  /**
   * Sends several transactions with one approval that binds exactly them (ADR-0023 §8). Each is
   * its own transaction: one that cannot be prepared, or fails later, does not undo the others.
   * They are sent one after another, each simulated again just before it is signed.
   */
  async sendBatch(
    items: readonly SolanaBatchItem[],
    batch: SolanaBatchOptions,
  ): Promise<SolanaBatchOutcome[]> {
    const outcomes: SolanaBatchOutcome[] = items.map(() => ({ status: "skipped" }));
    if (items.some(({ origin }) => origin.bundle !== undefined)) {
      return this.#batchInBundle(items);
    }
    const ready: { readonly at: number; readonly item: SolanaBatchItem; prepared: Prepared }[] = [];
    const failed = (at: number, error: unknown): void => {
      if (endsBatch(error)) {
        throw error;
      }
      outcomes[at] = { status: "failed", error };
    };

    for (const [at, item] of items.entries()) {
      if (batch.stopOnFailure && outcomes.some(isFailed)) {
        break;
      }
      try {
        const sent = await this.resume(item.target, item.origin);
        if (sent !== undefined) {
          outcomes[at] = { status: "sent", settled: sent };
          continue;
        }
        const intent = await item.build();
        if (intent !== undefined) {
          ready.push({ at, item, prepared: await this.#prepare(intent) });
        }
      } catch (error) {
        failed(at, error);
      }
    }
    if (ready.length === 0) {
      return outcomes;
    }
    // What was left out before the dialog was shown in it, so it does not stop what was approved.
    const leftOut = outcomes.filter(isFailed).length;

    this.#trace("limits");
    const before: SolanaWriteIntent[] = [];
    const stepUps = ready.map(({ prepared: { intent } }) => {
      const stepUp = this.#limits(intent, before);
      before.push(intent);
      return stepUp;
    });
    this.#trace("confirm");
    const { runId, signal } = batch;
    const grantId = this.#o.grants?.grantIdOf(runId);
    let approved: Authorization[] | undefined;
    // One rule for all of them, or the one dialog. In a scheduled run each is looked at in turn.
    const asked =
      grantId === undefined
        ? await this.#o.rules?.solana(
            runId,
            ready.map(({ prepared }) => askOf(prepared)),
            this.#anyAbove(ready.map(({ prepared }) => prepared.intent)),
            "batch-sell",
          )
        : undefined;
    const permit = asked?.permit;
    if (permit !== undefined) {
      approved = ready.map(({ prepared }) =>
        this.#o.broker.authorizePolicy(prepared.digest, permit.id),
      );
    } else if (grantId === undefined) {
      const { title, lines, describe } = batch.dialog(
        ready.map(({ at }) => at),
        outcomes,
      );
      const changes = sumOf(ready.map(({ prepared }) => prepared.changes));
      const { chainKey } = first(ready).prepared.intent;
      approved = await this.#o.broker.authorizeAll({
        runId,
        chain: chainKey,
        title,
        lines: [
          ...lines,
          ...this.#changeLines(describe, changes),
          ["Network fees", sol(chainKey, changes.fee)],
          ...this.#sentThrough(chainKey),
          ["Simulation", "Each succeeded on its own"],
          ...(asked?.note === undefined ? [] : [["Auto-signing", asked.note] as const]),
        ],
        digests: ready.map(({ prepared }) => prepared.digest),
        stepUp: stepUps.find((each) => each !== undefined),
        signal,
      });
      if (approved === undefined) {
        throw new PreflightError("confirm", "rejected", "Not approved, so nothing was sent.");
      }
    }

    for (const [i, { at, item, prepared }] of ready.entries()) {
      if (batch.stopOnFailure && outcomes.filter(isFailed).length > leftOut) {
        permit?.releases.slice(i).forEach((release) => {
          release();
        });
        break;
      }
      try {
        const own = permit && { ...permit, release: permit.releases[i] ?? permit.release };
        const each = approved?.[i];
        const { authorization, permit: rule } =
          each === undefined
            ? await this.#unattended(prepared, grantId ?? "", runId, "batch-sell")
            : { authorization: each, permit: own };
        const row = await this.#signAndSend(prepared, authorization, item.origin, rule);
        outcomes[at] = { status: "sent", settled: await this.settle(row.id, item.origin) };
      } catch (error) {
        if (endsBatch(error)) {
          // Nothing after this one is signed.
          permit?.releases.slice(i + 1).forEach((release) => {
            release();
          });
        }
        failed(at, error);
      }
    }
    return outcomes;
  }

  // --- Bundles (ADR-0023 §9) ---

  readonly #collected = new Map<string, Collected[]>();

  /** Whether transactions of this bundle were signed and may land or have landed. */
  bundleSigned(runId: string, key: string): boolean {
    return this.#o.store.ofBundle(runId, key).length > 0;
  }

  openBundle(runId: string, key: string): void {
    this.closeBundle(runId, key);
    this.#collected.set(bundleId(runId, key), []);
  }

  /** Forgets what was collected, and wipes the keys of accounts it did not get to create. */
  closeBundle(runId: string, key: string): void {
    const id = bundleId(runId, key);
    for (const { prepared } of this.#collected.get(id) ?? []) {
      const { chainKey, newAccount } = prepared.intent;
      if (newAccount !== undefined) {
        this.#o.vaults.forChain(chainKey).dropNewAccount(newAccount);
      }
    }
    this.#collected.delete(id);
  }

  /** Keeps a write for its bundle. What it answers is a rehearsal: the simulated changes. */
  #collect(prepared: Prepared, origin: Origin): SolanaSettled {
    const { intent, changes } = prepared;
    const all = this.#collected.get(bundleId(origin.runId, origin.bundle?.key));
    if (all === undefined) {
      throw new HiloError("node-failed", "This bundle is not being collected.");
    }
    all.push({ prepared, origin });
    const tx: SolanaTxRow = {
      id: "",
      family: "solana",
      runId: origin.runId ?? null,
      stepKey: origin.stepKey ?? null,
      seq: origin.seq,
      purpose: intent.purpose,
      chainKey: intent.chainKey,
      walletId: intent.wallet.id,
      from: intent.wallet.address,
      to: intent.to,
      hash: NOT_SENT,
      raw: "",
      fields: {
        digest: prepared.digest,
        blockhash: "",
        lastValidBlockHeight: "0",
        computeUnitLimit: "0",
        computeUnitPrice: "0",
        maxFee: "0",
      },
      summary: summaryOf(intent),
      state: "signed",
      replaces: null,
      createdAt: 0,
      updatedAt: 0,
    };
    return { tx, changes };
  }

  /** All or nothing, so a sale that cannot be planned ends the bundle. */
  async #batchInBundle(items: readonly SolanaBatchItem[]): Promise<SolanaBatchOutcome[]> {
    const outcomes: SolanaBatchOutcome[] = [];
    for (const { origin, target, build } of items) {
      if (origin.bundle?.phase === "replay") {
        const { runId = "", stepKey = "", seq } = origin;
        const sent = this.#o.store.forStep(runId, stepKey, seq) !== undefined;
        const settled = sent ? await this.resume(target, origin) : undefined;
        outcomes.push(settled === undefined ? { status: "skipped" } : { status: "sent", settled });
        continue;
      }
      const intent = await build();
      outcomes.push(
        intent === undefined
          ? { status: "skipped" }
          : { status: "sent", settled: this.#collect(await this.#prepare(intent), origin) },
      );
    }
    return outcomes;
  }

  /**
   * Sends what was collected as one Jito bundle: all of it lands in the same block, or none of it.
   * One dialog shows every transaction and approves exactly those, for `tries` attempts. Each
   * attempt is signed only once the one before can never land.
   */
  async sendBundle(
    { key, tip, tipAccount, tries }: BundleToSend,
    origin: Origin,
  ): Promise<BundleResult> {
    const { store, chain } = this.#o;
    const { runId = "" } = origin;
    const open = store.ofBundle(runId, key);
    if (open.length > 0) {
      // Signed before a crash: those very bytes land, or nothing does.
      return this.#landing(open, origin);
    }
    const scheduled = this.#o.grants?.grantIdOf(runId) !== undefined;
    const collected = this.#collected.get(bundleId(runId, key)) ?? [];
    assertBundle(collected.map(({ prepared }) => prepared.intent.chainKey));
    const all = await this.#withTip(collected, key, tip, tipAccount, origin);
    assertBundle(all.map(({ prepared }) => prepared.intent.chainKey));
    const { chainKey } = first(all).prepared.intent;

    await this.#simulateTogether(all);

    this.#trace("limits");
    const before: SolanaWriteIntent[] = [];
    const stepUp = all
      .map(({ prepared: { intent } }) => {
        const above = this.#limits(intent, before);
        before.push(intent);
        return above;
      })
      .find((above) => above !== undefined);
    this.#trace("confirm");
    // A new account's key signs once, so such a bundle cannot be signed again.
    const creates = all.some(({ prepared }) => prepared.intent.newAccount !== undefined);
    const attempts = creates ? 1 : tries;
    const digests = all.map(({ prepared }) => prepared.digest);
    // Matched without the tip, which no block of the script asked for: it counts as a cost.
    const asked = await this.#o.rules?.solana(
      runId,
      collected.map(({ prepared }, at) => {
        const ask = askOf(prepared);
        const fees = all.reduce((sum, each) => sum + each.prepared.changes.fee, 0n);
        const own = collected.reduce((sum, each) => sum + each.prepared.changes.fee, 0n);
        const extra = at === collected.length - 1 ? tip + (fees > own ? fees - own : 0n) : 0n;
        return { ...ask, costs: ask.costs + extra };
      }),
      this.#anyAbove(all.map(({ prepared }) => prepared.intent)),
      "bundle",
    );
    const permit = asked?.permit;
    if (scheduled && permit === undefined) {
      throw new PreflightError(
        "confirm",
        "rejected",
        "A schedule's grant does not cover a Bundle. Allow it with a rule in Settings, or run the script yourself.",
      );
    }
    const everyDigest = Array.from({ length: attempts }, () => digests).flat();
    const approved =
      permit !== undefined
        ? everyDigest.map((each) => this.#o.broker.authorizePolicy(each, permit.id))
        : await this.#o.broker.authorizeAll({
            runId,
            chain: chainKey,
            title: `Send a bundle of ${String(all.length)} transaction${all.length === 1 ? "" : "s"}`,
            lines: [
              ...this.#bundleLines(all, tip, attempts, creates),
              ...(asked?.note === undefined ? [] : [["Auto-signing", asked.note] as const]),
            ],
            digests: everyDigest,
            stepUp,
            signal: origin.signal,
          });
    if (approved === undefined) {
      throw new PreflightError("confirm", "rejected", "Not approved, so nothing was sent.");
    }

    let result: BundleResult = { landed: false, count: all.length, reason: "" };
    for (let attempt = 0; attempt < attempts && !result.landed; attempt += 1) {
      const authorizations = approved.slice(attempt * all.length, (attempt + 1) * all.length);
      const say = `attempt ${String(attempt + 1)} of ${String(attempts)}`;
      const wallets = [...new Set(all.map(({ prepared }) => prepared.intent.wallet.address))];
      // In one order for everyone, so two bundles cannot wait for each other.
      const signed = await wallets
        .sort()
        .reduceRight<() => Promise<SolanaTxRow[]>>(
          (use, wallet) => () => this.#queue.run(`${chainKey}:${wallet}`, use),
          () => this.#signTogether(all, authorizations, key, origin, permit),
        )()
        .catch((error: unknown) => {
          // At most one attempt lands, so the rule is charged once: it goes back if none was signed.
          if (attempt === 0) {
            permit?.release();
          }
          throw error;
        });
      if (attempt === 0) {
        sayRule(origin, permit);
      }
      origin.report?.note?.(`Bundle sent (${say}). Waiting for it to land.`);
      try {
        this.#trace("broadcast");
        await chain.sendBundle(
          chainKey,
          signed.map(({ raw }) => raw),
        );
        for (const { id } of signed) {
          this.#setState(id, "broadcast");
        }
      } catch (error) {
        if (error instanceof SolanaRefusedError) {
          for (const { id } of signed) {
            this.#setState(id, "refused");
          }
          return { landed: false, count: all.length, reason: error.message };
        }
        // No answer: it may have arrived. Waiting sends the same bytes again.
      }
      result = await this.#landing(signed, origin);
      if (!result.landed) {
        origin.report?.note?.(`The bundle did not land (${say}).`);
      }
    }
    return result;
  }

  /** The tip goes into the last transaction, or into one of its own if it does not fit there. */
  async #withTip(
    collected: readonly Collected[],
    key: string,
    tip: bigint,
    tipAccount: SolanaAddress,
    origin: Origin,
  ): Promise<Collected[]> {
    const last = collected.at(-1);
    if (last === undefined) {
      return [];
    }
    const { intent } = last.prepared;
    const pays = getTransferSolInstruction({
      source: createNoopSigner(address(intent.wallet.address)),
      destination: address(tipAccount),
      amount: tip,
    });
    const { receives } = intent;
    const spends = [...intent.spends, { token: "native", amount: tip }];
    const rest = collected.slice(0, -1);
    const tag = ({ prepared, origin: own }: Collected, at: number, size: number): Collected => ({
      origin: own,
      prepared: {
        ...prepared,
        intent: {
          ...prepared.intent,
          meta: {
            ...prepared.intent.meta,
            [BUNDLE]: key,
            [BUNDLE_AT]: String(at),
            [BUNDLE_SIZE]: String(size),
          },
        },
      },
    });
    let all: Collected[];
    try {
      const prepared = await this.#prepare({
        ...intent,
        instructions: [...intent.instructions, pays],
        spends,
        ...(receives?.token === "native"
          ? { receives: { ...receives, amount: receives.amount - tip } }
          : {}),
      });
      all = [...rest, { ...last, prepared }];
    } catch (error) {
      if (!(error instanceof TooLargeError)) {
        throw error;
      }
      const prepared = await this.#prepare({
        purpose: "transfer",
        chainKey: intent.chainKey,
        wallet: intent.wallet,
        to: tipAccount,
        instructions: [pays],
        spends: [{ token: "native", amount: tip }],
        title: "Tip for the bundle",
        lines: [["To", `${tipAccount} (Jito)`]],
        describe: intent.describe,
      });
      all = [...collected, { prepared, origin }];
    }
    return all.map((each, at) => tag(each, at, all.length));
  }

  #bundleLines(
    all: readonly Collected[],
    tip: bigint,
    attempts: number,
    creates: boolean,
  ): (readonly [string, string])[] {
    const { chainKey } = first(all).prepared.intent;
    const wallets = new Map(all.map(({ prepared: { intent } }) => [intent.wallet.address, intent]));
    const ofWallet = (owner: SolanaAddress): Collected[] =>
      all.filter(({ prepared }) => prepared.intent.wallet.address === owner);
    const fees = all.reduce((total, { prepared }) => total + prepared.changes.fee, 0n);
    return [
      ...all.map(({ prepared: { intent } }, at): readonly [string, string] => [
        `${String(at + 1)}. ${intent.wallet.label}`,
        [intent.title, ...intent.lines.map(([label, value]) => `${label}: ${value}`)].join(" · "),
      ]),
      ...[...wallets].flatMap(([owner, { wallet }]) => {
        const own = ofWallet(owner);
        // Each transaction words its own tokens.
        const describe = (spend: Spend): string =>
          own
            .map(({ prepared }) => prepared.intent.describe(spend))
            .find((said) => !said.includes(" units of token ")) ??
          first(own).prepared.intent.describe(spend);
        const changes = sumOf(own.map(({ prepared }) => prepared.changes));
        return this.#changeLines(describe, changes).map(
          ([label, value]) =>
            [`${label.split(" ")[0] ?? ""} ${wallet.label}`, value] as readonly [string, string],
        );
      }),
      ["Tip", `${sol(chainKey, tip)}, paid by the last wallet only if the bundle lands`],
      ["Network fees", sol(chainKey, fees)],
      ["All or nothing", "Every transaction lands in the same block, or none does"],
      [
        "If it does not land",
        attempts > 1
          ? `Signed and sent again, ${String(attempts)} times in all. It can land only once`
          : creates
            ? "It is not tried again: a new account's key signs only once"
            : "It is not tried again",
      ],
      ["Simulation", "Succeeded, one after another"],
    ];
  }

  /** With the state as it is now, in order: what each one leaves behind counts for the next. */
  async #simulateTogether(all: readonly Collected[]): Promise<void> {
    this.#trace("simulate");
    const { chainKey } = first(all).prepared.intent;
    const recent = await this.#o.chain.latestBlockhash(chainKey);
    const wires = all.map(
      ({ prepared: { intent, units, price } }) => this.#compile(intent, recent, units, price).wire,
    );
    const failure = await this.#o.chain.simulateBundle(chainKey, wires);
    if (failure !== undefined) {
      throw new PreflightError(
        "simulate",
        "rejected",
        `The bundle would fail: ${failure}. Nothing was sent.`,
      );
    }
  }

  /** Checks everything again, signs all of them with one blockhash, and journals them at once. */
  async #signTogether(
    all: readonly Collected[],
    authorizations: readonly Authorization[],
    key: string,
    origin: Origin,
    permit: Permit | undefined,
  ): Promise<SolanaTxRow[]> {
    const before: SolanaWriteIntent[] = [];
    for (const [i, { prepared }] of all.entries()) {
      const above = this.#limits(prepared.intent, before, permit !== undefined);
      before.push(prepared.intent);
      if (
        above !== undefined &&
        authorizations[i]?.level !== "step-up" &&
        permit?.overridesLimits !== true
      ) {
        throw new PreflightError(
          "limits",
          "rejected",
          `${above} Other transactions were approved while this one waited, so nothing was sent. Run it again to approve it with your vault password.`,
        );
      }
    }
    const { chainKey } = first(all).prepared.intent;
    await this.#simulateTogether(all);
    const recent = await this.#freshBlockhash(chainKey, first(all).prepared.digest, origin.signal);
    const ready: { readonly messageBytes: Uint8Array; readonly fee: bigint }[] = [];
    for (const { prepared } of all) {
      const { intent, units, price } = prepared;
      const { wire, messageBytes } = this.#compile(intent, recent, units, price);
      const again = await this.#simulate(intent, wire, false);
      this.#withinDeclared(intent, again.changes);
      ready.push({ messageBytes, fee: again.changes.fee });
    }
    if (this.#collected.get(bundleId(origin.runId, key)) === undefined) {
      throw new HiloError("stopped", "The bundle ended before it was signed. Nothing was sent.");
    }
    this.#ruleStillActive(permit);
    this.#beforeSigning(origin);
    const signed = all.map(({ prepared, origin: own }, i) => {
      const authorization = authorizations[i];
      const bytes = ready[i];
      if (authorization === undefined || bytes === undefined) {
        throw new Error("A transaction of the bundle was not approved.");
      }
      const { messageBytes, fee } = bytes;
      return this.#sign(prepared, authorization, { recent, messageBytes }, own, fee, permit);
    });
    this.#trace("journal");
    return this.#o.store.recordAll(signed);
  }

  /**
   * Waits until the whole bundle landed, or until none of it can land any more. Only ever sends all
   * of it, never one part, and never signs.
   */
  #landing(txs: readonly SolanaTxRow[], origin: Origin): Promise<BundleResult> {
    return keepingOutcome(this.#land(txs, origin));
  }

  async #land(txs: readonly SolanaTxRow[], origin: Origin): Promise<BundleResult> {
    const { chain, store } = this.#o;
    const count = txs.length;
    const { chainKey, fields } = first(txs);
    // Journaled together, so this only fails if the database was changed by hand.
    const whole = count === Number(first(txs).summary.meta?.[BUNDLE_SIZE]);
    if (txs.every(({ id }) => store.require(id).state === "confirmed")) {
      return { landed: true, count };
    }
    this.#trace("receipt");
    let missing = 0;
    let sentAt = Date.now();
    const patience = new Patience();
    for (;;) {
      let height: bigint;
      let statuses: (SolanaStatus | undefined)[];
      try {
        height = await chain.finalizedHeight(chainKey);
        statuses = await Promise.all(txs.map(({ hash }) => chain.status(chainKey, hash)));
        patience.answered();
      } catch (error) {
        patience.failed(error);
        await sleep(this.#o.pollMs ?? 1_000, origin.signal);
        continue;
      }
      const there = statuses.filter((status) => status !== undefined);
      const settled = there.filter(({ commitment }) => commitment !== "processed");
      if (settled.length === count && settled.every(({ failure }) => failure === undefined)) {
        for (const { id } of txs) {
          this.#setState(id, "confirmed");
        }
        return { landed: true, count };
      }
      if (height > BigInt(fields.lastValidBlockHeight)) {
        missing += 1;
        if (missing >= EXPIRED_AFTER_LOOKS) {
          if (there.length > 0) {
            throw this.#partial(txs, statuses);
          }
          for (const { id } of txs) {
            this.#setState(id, "expired");
          }
          const reason = "No block took the bundle before it expired. A higher tip may help.";
          return { landed: false, count, reason };
        }
      } else if (
        whole &&
        there.length === 0 &&
        !this.#o.killSwitch.tripped &&
        Date.now() - sentAt >= RESEND_MS
      ) {
        sentAt = Date.now();
        // It may have arrived the first time, so no answer here proves anything.
        await chain
          .sendBundle(
            chainKey,
            txs.map(({ raw }) => raw),
          )
          .catch(() => undefined);
      }
      await sleep(this.#o.pollMs ?? 1_000, origin.signal);
    }
  }

  /** Should not happen, but Jito warns it can after a fork in the chain. Never sent again. */
  #partial(
    txs: readonly SolanaTxRow[],
    statuses: readonly (SolanaStatus | undefined)[],
  ): HiloError {
    const landed: string[] = [];
    for (const [i, { id }] of txs.entries()) {
      const status = statuses[i];
      this.#setState(
        id,
        status === undefined ? "expired" : status.failure === undefined ? "confirmed" : "failed",
      );
      if (status !== undefined) {
        landed.push(String(i + 1));
      }
    }
    return new HiloError(
      "node-failed",
      `Only part of the bundle landed: transaction ${landed.join(", ")} of ${String(txs.length)}. The network split it, which is rare. Nothing was sent again. See Run History before you go on.`,
      { outcomeUnknown: true },
    );
  }

  /** Everything before the user is asked: checks, simulation, compute budget and fee. */
  async #prepare(intent: SolanaWriteIntent): Promise<Prepared> {
    const { chain } = this.#o;
    this.#trace("validate");
    this.#validate(intent);

    this.#trace("simulate");
    const first = await chain.latestBlockhash(intent.chainKey);
    const trial = await this.#simulate(
      intent,
      this.#compile(intent, first, MAX_UNITS, 0n).wire,
      true,
    );

    this.#trace("gas");
    const roomy = (trial.units * 12n) / 10n + 1_000n;
    const units = roomy > MAX_UNITS ? MAX_UNITS : roomy;
    const price = priorityPrice(
      await chain.priorityFees(intent.chainKey, writableAccounts(intent)),
      units,
    );
    const final = this.#compile(intent, first, units, price);
    // As it will be signed: its real fee, and whether the compute limit is enough.
    const { changes } = await this.#simulate(intent, final.wire, true);
    this.#withinDeclared(intent, changes);
    const digest = solanaApprovalDigest(intent.chainKey, final.messageBytes);
    return { intent, units, price, changes, digest };
  }

  /** Whether any of these, one after another, is above a spending limit. */
  #anyAbove(intents: readonly SolanaWriteIntent[]): boolean {
    return intents.some(
      (intent, at) => this.#limits(intent, intents.slice(0, at), true) !== undefined,
    );
  }

  #ruleStillActive(permit: Permit | undefined): void {
    if (permit !== undefined && this.#o.rules?.isActive(permit.id) !== true) {
      throw new PreflightError("confirm", "rejected", ruleStopped(permit));
    }
  }

  async #signAndSend(
    prepared: Prepared,
    authorization: Authorization,
    origin: Origin,
    permit: Permit | undefined,
  ): Promise<SolanaTxRow> {
    const { intent, units, price, digest } = prepared;
    const grantId = authorization.level === "granted" ? authorization.grantId : undefined;
    let signedIt = false;
    const sending = this.#queue.run(`${intent.chainKey}:${intent.wallet.address}`, async () => {
      // Again, under this wallet's lock: others may have been approved while the dialog was open.
      const now = this.#limits(intent, [], authorization.grantId !== undefined);
      const settled = authorization.level === "step-up" || permit?.overridesLimits === true;
      if (now !== undefined && !settled) {
        throw new PreflightError(
          "limits",
          "rejected",
          `${now} Other transactions were approved while this one waited, so nothing was sent. Run it again to approve it with your vault password.`,
        );
      }
      const recent = await this.#freshBlockhash(intent.chainKey, digest, origin.signal);
      const fresh = this.#compile(intent, recent, units, price);
      // Prices and balances may have moved since the dialog opened.
      const again = await this.#simulate(intent, fresh.wire, false);
      this.#withinDeclared(intent, again.changes);
      this.#ruleStillActive(permit);
      if (grantId !== undefined) {
        try {
          this.#o.grants?.useSolana(grantId, intent, costsOf(intent, again.changes));
        } catch (error) {
          throw new PreflightError(
            "confirm",
            "rejected",
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      this.#beforeSigning(origin);

      const ready = this.#sign(
        prepared,
        authorization,
        { recent, messageBytes: fresh.messageBytes },
        origin,
        again.changes.fee,
        permit,
      );
      signedIt = true;
      this.#trace("journal");
      const signed = this.#o.store.recordSigned(ready);
      this.#trace("broadcast");
      await this.#firstBroadcast(signed);
      origin.report?.submitted(signed);
      sayRule(origin, permit);
      return signed;
    });
    return sending.catch((error: unknown) => {
      if (!signedIt) {
        permit?.release();
      }
      throw error;
    });
  }

  /** Signs, and describes the transaction for the journal, which must have it before it is sent. */
  #sign(
    { intent, units, price, digest }: Prepared,
    authorization: Authorization,
    {
      recent,
      messageBytes,
    }: { readonly recent: RecentBlockhash; readonly messageBytes: Uint8Array },
    origin: Pick<Origin, "runId" | "stepKey" | "seq">,
    fee: bigint,
    permit: Permit | undefined,
  ): NewSolanaTx {
    this.#trace("sign");
    const keystore = this.#o.vaults.forChain(intent.chainKey);
    const { wire, signature } = keystore.signSolanaTransaction(
      intent.wallet.index,
      intent.wallet.address,
      intent.chainKey,
      authorization,
      messageBytes,
      intent.newAccount,
    );
    this.#signed.set(digest, recent.blockhash);
    return {
      family: "solana",
      runId: origin.runId,
      stepKey: origin.stepKey,
      seq: origin.seq,
      purpose: intent.purpose,
      chainKey: intent.chainKey,
      walletId: intent.wallet.id,
      from: intent.wallet.address,
      to: intent.to,
      hash: signature,
      raw: wire,
      fields: {
        digest,
        blockhash: recent.blockhash,
        lastValidBlockHeight: recent.lastValidBlockHeight.toString(),
        computeUnitLimit: units.toString(),
        computeUnitPrice: price.toString(),
        maxFee: fee.toString(),
      },
      summary: withRule(summaryOf(intent), permit),
      replaces: undefined,
      spends: counted(intent),
    };
  }

  /**
   * Finishes what this step already signed, if anything. Only once that expired, and so can never
   * land, may the step sign again: then this returns undefined. An action calls it before it builds
   * anything, so a resumed step needs no quote and no balance to finish.
   */
  async resume(target: SolanaTarget, origin: Origin): Promise<SolanaSettled | undefined> {
    if (origin.runId === undefined || origin.stepKey === undefined) {
      return undefined;
    }
    if (origin.bundle?.phase === "collect") {
      return undefined; // only a bundle that was never signed, or never landed, is collected
    }
    const row = this.#o.store.forStep(origin.runId, origin.stepKey, origin.seq);
    if (row === undefined) {
      if (origin.bundle?.phase === "replay") {
        throw new HiloError(
          "node-failed",
          "The bundle landed, but without a transaction for this block. Nothing else was sent. See Run History.",
        );
      }
      return undefined;
    }
    this.#trace("resume");
    if (
      row.purpose !== target.purpose ||
      row.chainKey !== target.chainKey ||
      row.from !== target.wallet.address ||
      (target.to !== undefined && row.to !== target.to)
    ) {
      throw new PreflightError(
        "resume",
        "bad-value",
        "This step already sent a different transaction (see Run History), so it was not sent again. Start a new run instead of resuming this one.",
      );
    }
    if (origin.bundle !== undefined) {
      origin.report?.submitted(row);
    }
    try {
      return await this.settle(row.id, origin);
    } catch (error) {
      if (error instanceof ExpiredError) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * Waits until the transaction lands, or can never land. Meanwhile it sends the same signed bytes
   * again; it never signs anything new.
   */
  settle(id: string, origin: Waiting): Promise<SolanaSettled> {
    return keepingOutcome(this.#settle(id, origin));
  }

  async #settle(id: string, origin: Waiting): Promise<SolanaSettled> {
    const { chain, store } = this.#o;
    this.#trace("receipt");
    const wanted = origin.confirmations > 1 ? "finalized" : "confirmed";
    let missing = 0;
    let sentAt = 0;
    const patience = new Patience();
    for (;;) {
      const tx = solanaTx(store.require(id));
      if (tx.state === "cancelled") {
        throw this.#cancelled(tx, origin);
      }
      // The height first: a transaction that lands between the two looks is still found.
      let height: bigint;
      let status: SolanaStatus | undefined;
      let changes: WalletChanges | undefined;
      try {
        height = await chain.finalizedHeight(tx.chainKey);
        status = await chain.status(tx.chainKey, tx.hash);
        const done = status?.commitment === "finalized" || status?.commitment === wanted;
        if (done && status?.failure === undefined) {
          changes = await chain.changes(tx.chainKey, tx.hash, tx.from);
        }
        patience.answered();
      } catch (error) {
        patience.failed(error);
        await sleep(this.#o.pollMs ?? 1_000, origin.signal);
        continue;
      }
      if (status !== undefined) {
        missing = 0;
        if (status.failure !== undefined && status.commitment !== "processed") {
          this.#setState(id, "failed");
          const reason = `The transaction landed but failed: ${status.failure}. It paid the network fee and changed nothing else.`;
          origin.report?.failed(tx, reason);
          throw new PreflightError("receipt", "node-failed", reason);
        }
        if (changes !== undefined) {
          this.#setState(id, "confirmed");
          origin.report?.confirmed(tx);
          return { tx: solanaTx(store.require(id)), changes };
        }
      } else if (height > BigInt(tx.fields.lastValidBlockHeight)) {
        // Finalized past its last block. Public RPCs balance requests over nodes that lag each
        // other, so one look is not proof.
        missing += 1;
        if (missing >= EXPIRED_AFTER_LOOKS) {
          if (await this.#landedBefore(tx)) {
            this.#setState(id, "confirmed");
            throw new HiloError(
              "node-failed",
              "This transaction landed, but the RPC no longer has its record, so what it changed is unknown. It was not sent again. See Run History, and start a new run from there.",
            );
          }
          throw this.#expired(tx, origin);
        }
      } else if (
        tx.state !== "stopping" &&
        !inBundle(tx) &&
        !this.#o.killSwitch.tripped &&
        // One without an answer goes again at once; one the node took, after a while.
        Date.now() - Math.max(sentAt, tx.state === "broadcast" ? tx.updatedAt : 0) >= RESEND_MS
      ) {
        sentAt = Date.now();
        await this.#rebroadcast(tx);
      }
      await sleep(this.#o.pollMs ?? 1_000, origin.signal);
    }
  }

  /**
   * Speed up: sends the same signed bytes again (also undoing a Cancel). Signing a second one with
   * a higher fee could land both, so Hilo never does that while the first can still land.
   */
  async resend(id: string): Promise<void> {
    const tx = this.#stillOpen(id);
    if (this.#o.killSwitch.tripped) {
      throw new HiloError("killed", "The kill switch is on, so nothing was sent.");
    }
    await this.#o.chain.broadcast(tx.chainKey, tx.raw);
    this.#setState(id, "broadcast");
  }

  /** Cancel: stops sending the bytes. Unless it already got through, it expires in about a minute. */
  stop(id: string): void {
    this.#stillOpen(id);
    this.#setState(id, "stopping");
  }

  /** Where a transaction stands, for the history. */
  async status(id: string): Promise<TxStatus> {
    const tx = solanaTx(this.#o.store.require(id));
    if (tx.state !== "signed" && tx.state !== "broadcast" && tx.state !== "stopping") {
      return tx.state;
    }
    const height = await this.#o.chain.finalizedHeight(tx.chainKey);
    const status = await this.#o.chain.status(tx.chainKey, tx.hash);
    if (status !== undefined && status.commitment !== "processed") {
      return status.failure === undefined ? "confirmed" : "failed";
    }
    const stopping = tx.state === "stopping";
    if (status === undefined && height > BigInt(tx.fields.lastValidBlockHeight)) {
      return stopping ? "cancelled" : "expired";
    }
    return stopping ? "stopping" : "pending";
  }

  #stillOpen(id: string): SolanaTxRow {
    const tx = solanaTx(this.#o.store.require(id));
    if (!unsettled(tx)) {
      throw new HiloError("bad-value", "This transaction has already ended.");
    }
    if (inBundle(tx)) {
      throw new HiloError(
        "bad-value",
        "This transaction is part of a bundle, which lands or expires as a whole, in about a minute.",
      );
    }
    return tx;
  }

  /**
   * Whether a transaction the RPC does not find landed all the same: RPCs forget old ones. What it
   * created is still on the chain, whatever the RPC remembers.
   */
  async #landedBefore(tx: SolanaTxRow): Promise<boolean> {
    const created = tx.summary.meta?.[NEW_ACCOUNT];
    return (
      tx.state === "confirmed" ||
      (created !== undefined && (await this.#o.chain.accountExists(tx.chainKey, created)))
    );
  }

  /** Nothing left the wallet, so it no longer counts toward the limits either. */
  #expired(tx: SolanaTxRow, origin: Pick<Origin, "report">): HiloError {
    if (tx.state === "stopping") {
      this.#setState(tx.id, "cancelled");
      this.#o.store.dropSpends([tx.id]);
      return this.#cancelled(tx, origin);
    }
    this.#setState(tx.id, "expired");
    const error = new ExpiredError();
    origin.report?.failed(tx, error.message);
    return error;
  }

  #cancelled(tx: SolanaTxRow, origin: Pick<Origin, "report">): HiloError {
    const reason =
      "You cancelled this transaction: Hilo stopped sending it, and it expired without landing.";
    origin.report?.failed(tx, reason);
    return new HiloError("cancelled", reason);
  }

  #setState(id: string, state: TxState): void {
    this.#o.store.setState(id, state);
    this.#o.onChange?.(id);
  }

  #trace(stage: Stage): void {
    for (const observer of this.#observers) {
      observer(stage);
    }
  }

  /** On mainnet, who sees the transaction before it lands. */
  #sentThrough(chainKey: string): (readonly [string, string])[] {
    const route = this.#o.chain.sentThrough?.(chainKey);
    return route === undefined ? [] : [["Sent through", route]];
  }

  #validate(intent: SolanaWriteIntent): void {
    const refuse = (message: string): PreflightError =>
      new PreflightError("validate", "bad-value", message);
    const chain = findChain(intent.chainKey);
    if (chain?.family !== "solana") {
      throw refuse(`Unknown Solana network "${intent.chainKey}".`);
    }
    const refusal = networkRefusal(chain, this.#o);
    if (refusal !== undefined) {
      throw refuse(refusal);
    }
    const wrongVault = vaultRefusal(intent.wallet, chain);
    if (wrongVault !== undefined) {
      throw refuse(wrongVault);
    }
    if (intent.instructions.length === 0) {
      throw refuse("This transaction does nothing.");
    }
    for (const instruction of intent.instructions) {
      if (instruction.programAddress === COMPUTE_BUDGET_PROGRAM_ADDRESS) {
        throw refuse("The compute budget is set by Hilo, not by the step.");
      }
      for (const { role, address: account } of instruction.accounts ?? []) {
        const signs = role === AccountRole.READONLY_SIGNER || role === AccountRole.WRITABLE_SIGNER;
        if (
          signs &&
          account !== (intent.wallet.address as string) &&
          account !== (intent.newAccount as string | undefined)
        ) {
          throw refuse("This transaction needs another wallet's signature, so it was refused.");
        }
      }
    }
    if ([...intent.spends.map((spend) => spend.amount), intent.rent ?? 0n].some((n) => n < 0n)) {
      throw refuse("An amount cannot be negative.");
    }
    if (this.#o.killSwitch.tripped) {
      throw new PreflightError(
        "validate",
        "killed",
        `The kill switch is on: ${this.#o.killSwitch.reason ?? "nothing is sent"}.`,
      );
    }
  }

  #compile(
    intent: SolanaDraft,
    recent: RecentBlockhash,
    units: bigint,
    microLamports: bigint,
  ): { readonly wire: string; readonly messageBytes: Uint8Array } {
    const instructions: readonly Instruction[] = [
      getSetComputeUnitLimitInstruction({ units: Number(units) }),
      getSetComputeUnitPriceInstruction({ microLamports }),
      ...intent.instructions,
    ];
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayer(address(intent.wallet.address), m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(recent, m),
      (m) => appendTransactionMessageInstructions(instructions, m),
    );
    const transaction = compileTransaction(
      compressTransactionMessageUsingAddressLookupTables(message, intent.lookupTables ?? {}),
    );
    const size = getTransactionSize(transaction);
    if (size > MAX_BYTES) {
      throw new TooLargeError(size);
    }
    return {
      wire: getBase64EncodedWireTransaction(transaction),
      messageBytes: Uint8Array.from(transaction.messageBytes),
    };
  }

  async #simulate(
    intent: SolanaDraft,
    wire: string,
    replaceBlockhash: boolean,
  ): Promise<SolanaSimulation> {
    const result = await this.#o.chain.simulate(
      intent.chainKey,
      wire,
      intent.wallet.address,
      replaceBlockhash,
    );
    if (result.failure !== undefined) {
      throw new PreflightError(
        "simulate",
        /insufficient|no SOL|too little SOL/i.test(result.failure)
          ? "insufficient-funds"
          : "rejected",
        `Simulation failed: ${result.failure}. Nothing was sent.`,
      );
    }
    return result;
  }

  /**
   * Refuses a transaction that takes more from the wallet than the limits were told about, or
   * brings in less than the step promised.
   */
  #withinDeclared(intent: SolanaWriteIntent, changes: WalletChanges): void {
    const declared = new Map(counted(intent).map(({ token, amount }) => [token, amount]));
    for (const { token, amount } of changesOf(changes)) {
      const loss = -amount;
      if (loss > (declared.get(token) ?? 0n)) {
        throw new PreflightError(
          "simulate",
          "rejected",
          `The simulation takes ${intent.describe({ token, amount: loss })} from the wallet, more than this step declared, so it was refused. Nothing was sent.`,
        );
      }
    }
    const { receives } = intent;
    if (receives !== undefined) {
      const gain =
        receives.token === "native" ? changes.sol : (changes.tokens.get(receives.token)?.raw ?? 0n);
      if (gain < receives.amount) {
        throw new PreflightError(
          "simulate",
          "rejected",
          `The simulation brings ${intent.describe({ token: receives.token, amount: gain < 0n ? 0n : gain })} into the wallet, less than the minimum of ${intent.describe(receives)}, so it was refused. Nothing was sent.`,
        );
      }
    }
  }

  /** `before` are the writes approved together with this one, not in the records yet. */
  #limits(
    intent: SolanaWriteIntent,
    before: readonly SolanaWriteIntent[] = [],
    preauthorized = false,
  ): string | undefined {
    const { wallet, chainKey, describe } = intent;
    const besides = before
      .filter((other) => other.wallet.address === wallet.address && other.chainKey === chainKey)
      .flatMap(counted);
    return this.#o.limits.check(wallet.address, chainKey, counted(intent), describe, {
      besides,
      preauthorized,
    }).stepUp;
  }

  #changeLines(
    describe: SolanaWriteIntent["describe"],
    changes: WalletChanges,
  ): (readonly [string, string])[] {
    const show = (sign: bigint): string =>
      changesOf(changes)
        .filter(({ amount }) => amount * sign > 0n)
        .map(({ token, amount }) => describe({ token, amount: amount * sign }))
        .join(" and ");
    const lines: [string, string][] = [
      ["Leaves your wallet", show(-1n)],
      ["Arrives in your wallet", show(1n)],
    ];
    return lines.filter(([, value]) => value !== "");
  }

  /** The last checks before a key is touched: the kill switch, and the run still wanting it. */
  #beforeSigning(origin: Pick<Origin, "beginIrreversible" | "signal">): void {
    if (this.#o.killSwitch.tripped) {
      throw new PreflightError("sign", "killed", "The kill switch is on, so nothing was signed.");
    }
    if (origin.signal?.aborted === true) {
      throw new PreflightError("sign", "stopped", "The run was stopped before signing.");
    }
    origin.beginIrreversible?.();
  }

  /**
   * A blockhash not yet used for this exact message. Two equal transfers in the same moment would
   * otherwise have the same signature, and the network would run only one of them.
   */
  async #freshBlockhash(
    chainKey: string,
    digest: string,
    signal: AbortSignal | undefined,
  ): Promise<RecentBlockhash> {
    for (;;) {
      const recent = await this.#o.chain.latestBlockhash(chainKey);
      if (this.#signed.get(digest) !== recent.blockhash) {
        return recent;
      }
      await sleep(Math.min(this.#o.pollMs ?? 400, 400), signal);
    }
  }

  async #firstBroadcast(tx: SolanaTxRow): Promise<void> {
    try {
      await this.#o.chain.broadcast(tx.chainKey, tx.raw);
      this.#setState(tx.id, "broadcast");
    } catch (error) {
      if (error instanceof SolanaRefusedError) {
        this.#setState(tx.id, "refused");
        throw new PreflightError("broadcast", "rpc", `${error.message} Nothing was sent.`);
      }
      // Unknown (e.g. a timeout): it may have arrived. Kept as signed; waiting re-sends it.
    }
  }

  /** The first send may have arrived, so no answer here proves anything. */
  async #rebroadcast(tx: SolanaTxRow): Promise<void> {
    try {
      await this.#o.chain.broadcast(tx.chainKey, tx.raw);
    } catch {
      return;
    }
    if (this.#o.store.require(tx.id).state === "signed") {
      this.#setState(tx.id, "broadcast");
    }
  }
}

/** Where the journal says a transaction belongs to a bundle, and at which place. */
const BUNDLE = "bundle";
const BUNDLE_AT = "bundleAt";
const BUNDLE_SIZE = "bundleSize";

function inBundle(tx: SolanaTxRow): boolean {
  return tx.summary.meta?.[BUNDLE] !== undefined;
}

function isFailed({ status }: SolanaBatchOutcome): boolean {
  return status === "failed";
}

function summaryOf({ title, lines, meta }: SolanaWriteIntent): TxSummary {
  return { title, lines, ...(meta === undefined ? {} : { meta }) };
}

function bundleId(runId: string | undefined, key: string | undefined): string {
  return `${runId ?? ""} ${key ?? ""}`;
}

function first<T>(all: readonly T[]): T {
  const [one] = all;
  if (one === undefined) {
    throw new Error("A bundle cannot be empty.");
  }
  return one;
}

function sumOf(all: readonly WalletChanges[]): WalletChanges {
  const tokens = new Map<string, { raw: bigint; decimals: number }>();
  for (const [token, { raw, decimals }] of all.flatMap((changes) => [...changes.tokens])) {
    tokens.set(token, { raw: (tokens.get(token)?.raw ?? 0n) + raw, decimals });
  }
  return {
    fee: all.reduce((total, { fee }) => total + fee, 0n),
    sol: all.reduce((total, changes) => total + changes.sol, 0n),
    tokens,
  };
}

/** SOL first, then each token: positive is a gain. */
function changesOf(changes: WalletChanges): Spend[] {
  return [
    { token: "native", amount: changes.sol },
    ...[...changes.tokens].map(([token, { raw }]) => ({ token, amount: raw })),
  ];
}
