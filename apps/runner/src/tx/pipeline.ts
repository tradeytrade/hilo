import { RevertedError, gasMarginPct } from "@hilo/chain";
import { HiloError, type HiloErrorCode, type KillSwitch, type BundlePart } from "@hilo/engine";
import {
  amountOf,
  findChain,
  formatAmount,
  nativeToken,
  vaultOfNetwork,
  type ChainInfo,
  type VaultKind,
} from "@hilo/graph";
import { isAddress, keccak256, type Address, type Hex } from "viem";
import type { Vaults } from "../keystore/vaults";
import { digestOf, type ApprovedFields, type Authorization } from "./authorization";
import type { ConfirmationBroker } from "./confirmations";
import { Patience } from "./patience";
import type { SpendingLimits } from "./limits";
import { networkRefusal, onMainnet, type MainnetGate } from "./mainnet-rules";
import type { NonceManager } from "./nonce-manager";
import { RefusedError, type CallRequest, type Receipt, type TxChain } from "./tx-chain";
import {
  evmTx,
  type EvmTxRow,
  type Spend,
  type TxPurpose,
  type TxRow,
  type TxState,
  type TxStore,
  type TxSummary,
} from "./tx-store";
import { UNLIMITED } from "../policies/facts";
import type { RuleGate } from "../policies/rule-gate";
import type { Permit } from "../policies/rules";
import type { Grants } from "../schedules/grants";

/** The pipeline's stages, in order (ARCHITECTURE §6.4). */
export const STAGES = [
  "validate",
  "simulate",
  "gas",
  "limits",
  "confirm",
  "sign",
  "journal",
  "broadcast",
  "receipt",
] as const;

export type Stage = (typeof STAGES)[number] | "resume";

/** A failure that names the stage it happened in. Nothing after that stage ran. */
export class PreflightError extends HiloError {
  constructor(
    readonly stage: Stage,
    code: HiloErrorCode,
    message: string,
  ) {
    super(code, message);
    this.name = "PreflightError";
  }
}

export interface WalletOfIntent {
  readonly id: string;
  readonly index: number;
  readonly address: Address;
  readonly label: string;
  /** The seed it comes from: it signs only for that vault's networks (ADR-0028). */
  readonly vault: VaultKind;
}

/** One on-chain write, as a capability wants it. */
export interface WriteIntent {
  readonly purpose: TxPurpose;
  readonly chainKey: string;
  readonly wallet: WalletOfIntent;
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
  /** What leaves the wallet: counted toward the limits and the 24-hour ledger. */
  readonly spends: readonly Spend[];
  /**
   * For ERC-20 approvals: checked against the token's limit (unlimited needs the password) and
   * counted toward the 24-hour ledger, since the spender can take that much.
   */
  readonly approval?: Spend;
  /**
   * The approval is for the swap this same step sends next, which counts the amount itself. Only
   * the swap sets it: the router can only pull tokens in a transaction the wallet sends.
   */
  readonly approvalSpentByNextTx?: true;
  /** The token that swap buys: a rule that does not allow it does not sign the approval either. */
  readonly approvalBuys?: string;
  readonly title: string;
  readonly lines: readonly (readonly [string, string])[];
  /** "0.5 ETH", for messages about limits. */
  readonly describe: (spend: Spend) => string;
  /** Facts the step needs after a resume, kept with the transaction. */
  readonly meta?: Readonly<Record<string, string>>;
}

/** Where a write comes from: a run's step (resumable) or a utility (Revoke). */
export interface Origin {
  readonly runId: string | undefined;
  readonly stepKey: string | undefined;
  /** Position within the step: a swap approves (0) and then swaps (1). */
  readonly seq: number;
  readonly confirmations: number;
  readonly signal?: AbortSignal | undefined;
  /** The engine's hook, called right before signing. */
  readonly beginIrreversible?: () => void;
  /** Told when the transaction was sent and how it ended, for the run's events. */
  readonly report?: TxReport | undefined;
  /** Inside a Bundle: the write is collected, or read back once the bundle landed. */
  readonly bundle?: BundlePart;
}

export interface TxReport {
  submitted(tx: TxRow): void;
  confirmed(tx: TxRow): void;
  failed(tx: TxRow, reason: string): void;
  /** Progress that is not about one transaction. */
  note?(message: string): void;
}

type Waiting = Pick<Origin, "confirmations" | "signal" | "report">;

export interface Settled {
  /** The transaction that landed (the original or one of its replacements). */
  readonly tx: EvmTxRow;
  readonly receipt: Receipt;
}

export type TxStatus =
  | "pending"
  | "dropped"
  | "underpriced"
  | "doomed"
  | "replaced"
  | "confirmed"
  | "failed"
  | "cancelled"
  | "refused"
  /** Solana only. */
  | "expired"
  | "stopping";

export interface PipelineOptions extends MainnetGate {
  readonly vaults: Vaults;
  readonly store: TxStore;
  readonly limits: SpendingLimits;
  readonly broker: ConfirmationBroker;
  readonly nonces: NonceManager;
  readonly chain: TxChain;
  readonly killSwitch: KillSwitch;
  /** The wallet behind a journaled transaction, for replacements. */
  readonly wallets: (walletId: string) => WalletOfIntent | undefined;
  /** How often to look for a receipt. */
  readonly pollMs?: number;
  /** Observes each stage as it starts (tests). */
  readonly trace?: (stage: Stage) => void;
  /** A journaled transaction changed state, for the editors' history. */
  readonly onChange?: (id: string) => void;
  /** Schedule grants: a run bound to one signs within it, without asking (ADR-0019). */
  readonly grants?: Grants;
  /** The owner's rules: what one covers is signed without asking (ADR-0028 §C). */
  readonly rules?: RuleGate;
}

/**
 * Waiting for a sent transaction ends with what happened to it, or with an error that says so. Any
 * other error (the RPC went away, the run stopped) leaves it open, and marks it: no loop may go on
 * to its next item as if this one had failed.
 */
export async function keepingOutcome<T>(waiting: Promise<T>): Promise<T> {
  try {
    return await waiting;
  } catch (error) {
    const known =
      error instanceof PreflightError ||
      (error instanceof HiloError && error.code !== "rpc" && error.code !== "stopped");
    if (known) {
      throw error;
    }
    throw new HiloError(
      error instanceof HiloError ? error.code : "rpc",
      error instanceof Error ? error.message : String(error),
      { cause: error, outcomeUnknown: true },
    );
  }
}

/** A transaction of a family (the original, or one that replaced it) that is in a block. */
interface Landed {
  readonly tx: EvmTxRow;
  readonly receipt: Receipt;
}

function evmRow(row: TxRow | undefined): EvmTxRow | undefined {
  return row === undefined ? undefined : evmTx(row);
}
/** Looks in a row that must find the nonce used, and no receipt, before a transaction is replaced. */
const REPLACED_AFTER_LOOKS = 3;
/** On mainnet, for at least this long: a provider may list receipts well after the block. */
const MAINNET_LAG_MS = 30_000;
/** What a plain transfer of nothing costs. */
const CANCEL_GAS = 21_000n;

export function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new HiloError("stopped", "The run was stopped while waiting for the transaction."));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new HiloError("stopped", "The run was stopped while waiting for the transaction."));
      },
      { once: true },
    );
  });
}

/**
 * Whether a journaled transaction is the one a resumed step asks for. A swap's calldata changes with
 * each quote and deadline, so for it only the destination and value are compared.
 */
function sameTransaction(sent: EvmTxRow, intent: WriteIntent): boolean {
  return (
    sent.purpose === intent.purpose &&
    sent.chainKey === intent.chainKey &&
    sent.from.toLowerCase() === intent.wallet.address.toLowerCase() &&
    sent.fields.to.toLowerCase() === intent.to.toLowerCase() &&
    BigInt(sent.fields.value) === intent.value &&
    (intent.purpose === "swap" || sent.fields.data.toLowerCase() === intent.data.toLowerCase())
  );
}

/** What a transaction counts toward the 24-hour ledger: its spends, and an approval's amount. */
function counted(intent: WriteIntent): readonly Spend[] {
  const { approval } = intent;
  return approval === undefined || approval.amount === 0n || intent.approvalSpentByNextTx === true
    ? intent.spends
    : [...intent.spends, approval];
}

/** Why a wallet may not write to a network: it comes from the other vault's seed (ADR-0028). */
export function vaultRefusal(
  wallet: { readonly label: string; readonly vault: VaultKind },
  chain: ChainInfo,
): string | undefined {
  const needed = vaultOfNetwork(chain.network);
  return wallet.vault === needed
    ? undefined
    : `${wallet.label} is a ${wallet.vault} wallet, and ${chain.name} needs a ${needed} one. Nothing was sent.`;
}

/** Kept with the transaction, so the history always says which rule signed it. */
export function withRule(summary: TxSummary, permit: Permit | undefined): TxSummary {
  return permit === undefined
    ? summary
    : {
        ...summary,
        lines: [...summary.lines, ["Matched rule", permit.name]],
        meta: { ...summary.meta, rule: permit.id },
      };
}

export function sayRule(origin: Pick<Origin, "report">, permit: Permit | undefined): void {
  if (permit !== undefined) {
    origin.report?.note?.(`Matched rule: ${permit.name}`);
  }
}

function ruleStopped({ name }: Permit): string {
  return `The rule "${name}" was changed or stopped before this was signed, so nothing was sent. Run it again.`;
}

/** It was charged before this wallet's turn came: the rule may have been paused or changed since. */
export function assertStands(permit: Permit | undefined): void {
  if (permit?.stands() === false) {
    throw new PreflightError("confirm", "rejected", ruleStopped(permit));
  }
}

/** "0.01 POL": an amount of the network's own coin. */
function coins(chainKey: string, raw: bigint): string {
  return formatAmount(amountOf(raw, nativeToken(chainKey)));
}

/** The most a journaled transaction can cost in fees. */
function maxFeeOf({ fields }: EvmTxRow): bigint {
  return BigInt(fields.gas) * BigInt(fields.maxFeePerGas) + BigInt(fields.dataFee ?? "0");
}

/** At least 12.5 % more than `old` (what nodes require to replace), and at least `market`. */
function bumped(old: bigint, market: bigint): bigint {
  const raised = (old * 1125n) / 1000n + 1n;
  return raised > market ? raised : market;
}

/**
 * The only way a transaction leaves Hilo (ARCHITECTURE §6.4, ADR-0019):
 * validate → simulate → gas and balance → limits → confirmation → sign → journal → broadcast →
 * receipt. Each stage must pass before the next starts; signing needs the authorization that only
 * the confirmation stage can produce, for exactly the fields checked before it.
 */
export class TxPipeline {
  readonly #o: PipelineOptions;
  readonly #observers = new Set<(stage: Stage) => void>();

  constructor(options: PipelineOptions) {
    this.#o = options;
  }

  /** Calls `observer` as each stage starts (tests, diagnostics). Returns how to stop. */
  observe(observer: (stage: Stage) => void): () => void {
    this.#observers.add(observer);
    return () => this.#observers.delete(observer);
  }

  get store(): TxStore {
    return this.#o.store;
  }

  async send(intent: WriteIntent, origin: Origin): Promise<Settled> {
    const { store, chain } = this.#o;
    // A step that already signed never signs again: it finishes what it sent (ADR-0009).
    if (origin.runId !== undefined && origin.stepKey !== undefined) {
      const sent = evmRow(store.forStep(origin.runId, origin.stepKey, origin.seq));
      if (sent !== undefined) {
        this.#trace("resume");
        if (!sameTransaction(sent, intent)) {
          throw new PreflightError(
            "resume",
            "bad-value",
            "This step already sent a different transaction (see Run History), so it was not sent again. Start a new run instead of resuming this one.",
          );
        }
        return this.settle(sent.id, origin);
      }
    }

    this.#trace("validate");
    const chainId = this.#validate(intent);
    if (onMainnet(intent.chainKey) && (intent.approval?.amount ?? 0n) >= UNLIMITED) {
      throw new PreflightError(
        "validate",
        "bad-value",
        "Hilo does not approve unlimited amounts on mainnet: the spender could take every token of this kind, now or later. Approve the amount you need.",
      );
    }
    const declared = intent.spends
      .filter((spend) => spend.token === "native")
      .reduce((sum, spend) => sum + spend.amount, 0n);
    if (intent.value > declared) {
      // Every native amount must reach the limits; a capability that forgot it is a bug.
      throw new PreflightError(
        "validate",
        "bad-value",
        "This transaction sends more of the native coin than it counts toward your limits, so it was refused. This is a bug in Hilo: please report it.",
      );
    }
    const call = {
      from: intent.wallet.address,
      to: intent.to,
      data: intent.data,
      value: intent.value,
    };

    this.#trace("simulate");
    try {
      await chain.simulate(intent.chainKey, call);
    } catch (error) {
      if (error instanceof RevertedError) {
        throw new PreflightError(
          "simulate",
          "rejected",
          `Simulation reverted: ${error.reason}. Nothing was sent.`,
        );
      }
      throw error;
    }

    this.#trace("gas");
    const estimate = await chain.estimateGas(intent.chainKey, call);
    const gas = (estimate * (100n + gasMarginPct(intent.chainKey))) / 100n;
    const fees = await chain.fees(intent.chainKey);
    const dataFee = await chain.dataFee(intent.chainKey, {
      chainId,
      to: intent.to,
      data: intent.data,
      value: intent.value,
      gas,
      maxFeePerGas: fees.maxFeePerGas,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    });
    const maxFee = gas * fees.maxFeePerGas + dataFee;
    await this.#checkBalance(intent.chainKey, intent.wallet, intent.value, maxFee);

    this.#trace("limits");
    const stepUp = this.#limits(intent, chainId, maxFee);

    this.#trace("confirm");
    const fields: ApprovedFields = {
      chainId,
      from: intent.wallet.address,
      to: intent.to,
      value: intent.value,
      data: intent.data,
      gas,
      maxFeePerGas: fees.maxFeePerGas,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    };
    const digest = digestOf(fields);
    const above = this.#limits(intent, chainId, maxFee, true);
    const grantId = this.#o.grants?.grantIdOf(origin.runId);
    const refusal =
      grantId === undefined
        ? undefined
        : above === undefined
          ? this.#o.grants?.refusal(grantId, intent, counted(intent), maxFee)
          : `${above} A scheduled run cannot ask for your vault password, so nothing was sent. Raise the limit or run the script yourself.`;
    // A scheduled run uses its own grant first; what that does not cover, a rule may.
    const asked =
      grantId !== undefined && refusal === undefined
        ? undefined
        : await this.#o.rules?.evm(origin.runId, intent, maxFee, above !== undefined);
    const permit = asked?.permit;
    if (refusal !== undefined && permit === undefined) {
      // Nobody is there to ask, and nothing outside the grant may be signed.
      throw new PreflightError(above === undefined ? "confirm" : "limits", "rejected", refusal);
    }
    const authorization =
      permit !== undefined
        ? this.#o.broker.authorizePolicy(digest, permit.id)
        : grantId === undefined
          ? await this.#o.broker.authorize({
              runId: origin.runId,
              chain: intent.chainKey,
              title: intent.title,
              lines: [
                ...intent.lines,
                ["Network fee (at most)", coins(intent.chainKey, maxFee)],
                ...this.#sentThrough(intent.chainKey),
                ["Simulation", "Succeeded"],
                ...(asked?.note === undefined ? [] : [["Auto-signing", asked.note] as const]),
              ],
              digest,
              stepUp,
              signal: origin.signal,
            })
          : this.#o.broker.authorizeGranted(digest, grantId);
    if (authorization === undefined) {
      throw new PreflightError("confirm", "rejected", "Not approved, so nothing was sent.");
    }

    let signedIt = false;
    const row = await this.#o.nonces
      .withNext(intent.chainKey, chainId, call.from, async (nonce) => {
        // Again, under this wallet's lock: other sends may have been approved while the dialog
        // was open, and only now is the ledger certain until this one is recorded.
        this.#limitsStill(
          authorization,
          this.#limits(intent, chainId, maxFee, authorization.grantId !== undefined),
          permit,
        );
        await this.#simulateAgain(intent.chainKey, call);
        assertStands(permit);
        if (grantId !== undefined && permit === undefined) {
          try {
            this.#o.grants?.use(grantId, intent, counted(intent), maxFee);
          } catch (error) {
            throw new PreflightError(
              "confirm",
              "rejected",
              error instanceof Error ? error.message : String(error),
            );
          }
        }
        this.#beforeSigning(origin);
        this.#trace("sign");
        const keystore = this.#o.vaults.forChain(intent.chainKey);
        const raw = keystore.signTransaction(intent.wallet.index, call.from, authorization, {
          type: "eip1559",
          chainId,
          nonce,
          to: intent.to,
          value: intent.value,
          data: intent.data,
          gas,
          maxFeePerGas: fees.maxFeePerGas,
          maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
        });
        signedIt = true;
        this.#trace("journal");
        const signed = store.recordSigned({
          runId: origin.runId,
          stepKey: origin.stepKey,
          seq: origin.seq,
          purpose: intent.purpose,
          chainKey: intent.chainKey,
          chainId,
          walletId: intent.wallet.id,
          from: call.from,
          nonce,
          hash: keccak256(raw),
          raw,
          fields: {
            to: intent.to,
            value: intent.value.toString(),
            data: intent.data,
            gas: gas.toString(),
            maxFeePerGas: fees.maxFeePerGas.toString(),
            maxPriorityFeePerGas: fees.maxPriorityFeePerGas.toString(),
            ...(dataFee === 0n ? {} : { dataFee: dataFee.toString() }),
          },
          summary: withRule(
            {
              title: intent.title,
              lines: intent.lines,
              ...(intent.meta === undefined ? {} : { meta: intent.meta }),
            },
            permit,
          ),
          replaces: undefined,
          spends: [...counted(intent), { token: "native", amount: maxFee }],
        });
        this.#trace("broadcast");
        await this.#broadcast(signed, true);
        origin.report?.submitted(signed);
        sayRule(origin, permit);
        return signed;
      })
      .catch((error: unknown) => {
        if (!signedIt) {
          permit?.release();
        }
        throw error;
      });
    return this.settle(row.id, origin);
  }

  /**
   * Waits until the transaction or one of its replacements has a receipt. Re-sends the same
   * signed bytes if the node forgot them; never signs anything new.
   */
  settle(originalId: string, origin: Waiting): Promise<Settled> {
    return keepingOutcome(this.#settle(originalId, origin));
  }

  async #settle(originalId: string, origin: Waiting): Promise<Settled> {
    const { store, chain } = this.#o;
    this.#trace("receipt");
    // How many looks in a row found the nonce used but no receipt of ours. Public RPCs balance
    // requests over nodes that lag each other, so one look is not proof (a wrong "replaced" could
    // make the user send again).
    let nonceUsed = 0;
    let usedSince: number | undefined;
    const patience = new Patience();
    // The same for sending: an RPC that takes nothing for a minute ends the wait, and says why.
    const sending = new Patience();
    const pause = (): Promise<void> => sleep(this.#o.pollMs ?? 1_000, origin.signal);
    for (;;) {
      const family = store.family(originalId).map(evmTx);
      const first = family[0];
      if (first === undefined) {
        throw new Error("Empty transaction family.");
      }
      // Every member is looked up, even one the node once refused: bytes that exist can land.
      let look: { readonly landed: Landed | undefined } | "no answer";
      let used: boolean;
      try {
        look = await this.#findReceipt(family).then(
          (landed) => ({ landed }),
          (error: unknown) => {
            // Some RPCs answer with an error for a transaction they never saw. It may still have
            // to be sent, so the nonce is looked up all the same.
            patience.failed(error);
            return "no answer" as const;
          },
        );
        used = (await chain.minedNonce(first.chainKey, first.from)) > first.nonce;
      } catch (error) {
        patience.failed(error);
        await pause();
        continue;
      }
      const landed = look === "no answer" ? undefined : look.landed;
      if (look !== "no answer") {
        patience.answered();
      }
      if (landed !== undefined) {
        await this.#waitConfirmations(landed.tx.chainKey, landed.receipt, origin);
        return this.#landed(family, landed.tx, landed.receipt, origin);
      }
      if (used) {
        // Without an answer about the receipts, a used nonce proves nothing: ours may have used it.
        nonceUsed += look === "no answer" ? 0 : 1;
        usedSince ??= Date.now();
        const lagging = onMainnet(first.chainKey) && Date.now() - usedSince < MAINNET_LAG_MS;
        if (nonceUsed < REPLACED_AFTER_LOOKS || lagging) {
          await pause();
          continue;
        }
        for (const tx of family) {
          this.#setState(tx.id, "replaced");
        }
        const reason =
          "Another transaction from this wallet used the same nonce, so this one can never land. If you did not send one, look at the wallet on the block explorer before running the script again.";
        origin.report?.failed(first, reason);
        throw new HiloError("node-failed", reason);
      }
      nonceUsed = 0;
      usedSince = undefined;
      // Only the newest member is re-sent if the node forgot it: an older one was replaced on
      // purpose (Speed up or Cancel), and sending it again would only compete with its successor.
      const latest = family.filter((tx) => tx.state !== "refused").at(-1);
      if (latest === undefined) {
        const reason = "The network refused this transaction, so it was never sent.";
        origin.report?.failed(first, reason);
        throw new PreflightError("broadcast", "rpc", `${reason} Check the wallet and try again.`);
      }
      // Sending the same bytes again is harmless, so no answer counts as "not known".
      if (!(await chain.known(latest.chainKey, latest.hash).catch(() => false))) {
        // A re-send never marks anything refused: the first send may have arrived after all.
        const unsent = await this.#broadcast(latest, false);
        if (unsent === undefined) {
          sending.answered();
        } else {
          sending.failed(unsent);
        }
      }
      await pause();
    }
  }

  async #findReceipt(family: readonly EvmTxRow[]): Promise<Landed | undefined> {
    for (const tx of family) {
      const receipt = await this.#o.chain.receipt(tx.chainKey, tx.hash);
      if (receipt !== undefined) {
        return { tx, receipt };
      }
    }
    return undefined;
  }

  /** Where an unsettled transaction stands, for the history (ADR-0013). */
  async status(id: string): Promise<TxStatus> {
    const { store, chain } = this.#o;
    const original = evmTx(store.originalOf(id));
    const family = store.family(original.id).map(evmTx);
    const done = family.find((tx) => ["confirmed", "failed", "cancelled"].includes(tx.state));
    if (done !== undefined) {
      return done.purpose === "cancel" ? "cancelled" : (done.state as TxStatus);
    }
    if (family.every((tx) => tx.state === "replaced")) {
      return "replaced";
    }
    // The network refused every one of them: none ever existed, and its nonce went to another.
    if (family.every((tx) => tx.state === "refused")) {
      return "refused";
    }
    const landed = await this.#findReceipt(family);
    if (landed !== undefined) {
      if (landed.tx.purpose === "cancel") {
        return "cancelled";
      }
      return landed.receipt.status === "reverted" ? "failed" : "confirmed";
    }
    if ((await chain.minedNonce(original.chainKey, original.from)) > original.nonce) {
      return "replaced";
    }
    const latest = family.filter((tx) => tx.state !== "refused").at(-1) ?? original;
    // Underpriced first: such a transaction cannot be mined, whether or not the node still holds
    // it (nodes evict it), so re-sending its bytes would not help.
    const { baseFeePerGas } = await chain.fees(latest.chainKey);
    if (BigInt(latest.fields.maxFeePerGas) < baseFeePerGas) {
      return "underpriced";
    }
    // Then doomed: a transaction in the mempool can stop being able to succeed, too.
    try {
      await chain.simulate(latest.chainKey, {
        from: latest.from,
        to: latest.fields.to,
        data: latest.fields.data,
        value: BigInt(latest.fields.value),
      });
    } catch (error) {
      if (error instanceof RevertedError) {
        return "doomed";
      }
      throw error;
    }
    return (await chain.known(latest.chainKey, latest.hash)) ? "pending" : "dropped";
  }

  /**
   * Speed up (same transaction, higher fees) or Cancel (nothing, to itself), with the same nonce, so
   * only one of them can ever land. Goes through simulation, limits and confirmation again.
   */
  async replace(id: string, kind: "speed-up" | "cancel"): Promise<EvmTxRow> {
    const { store, chain } = this.#o;
    const original = evmTx(store.originalOf(id));
    const family = store.family(original.id).map(evmTx);
    const latest = family.filter((tx) => tx.state !== "refused").at(-1) ?? original;
    const status = await this.status(original.id);
    if (!["pending", "dropped", "underpriced", "doomed"].includes(status)) {
      throw new HiloError(
        "node-failed",
        `This transaction is ${status}; there is nothing to replace.`,
      );
    }
    const wallet = this.#walletOf(original);
    const cancel = kind === "cancel";
    const call = cancel
      ? { from: original.from, to: original.from, data: "0x" as Hex, value: 0n }
      : {
          from: original.from,
          to: original.fields.to,
          data: original.fields.data,
          value: BigInt(original.fields.value),
        };

    this.#trace("validate");
    const chainId = this.#validate({
      chainKey: original.chainKey,
      wallet,
      to: call.to,
      value: call.value,
    });
    this.#trace("simulate");
    if (!cancel) {
      if (status === "doomed") {
        throw new PreflightError(
          "simulate",
          "rejected",
          "This transaction can no longer succeed (its simulation reverts). Cancel it instead.",
        );
      }
      await chain.simulate(original.chainKey, call);
    }
    this.#trace("gas");
    const market = await chain.fees(original.chainKey);
    const maxPriorityFeePerGas = bumped(
      BigInt(latest.fields.maxPriorityFeePerGas),
      market.maxPriorityFeePerGas,
    );
    let maxFeePerGas = bumped(BigInt(latest.fields.maxFeePerGas), market.maxFeePerGas);
    if (maxFeePerGas < maxPriorityFeePerGas) {
      maxFeePerGas = maxPriorityFeePerGas;
    }
    const gas = cancel
      ? await this.#cancelGas(original.chainKey, call)
      : BigInt(original.fields.gas);
    const dataFee = await chain.dataFee(original.chainKey, {
      chainId,
      to: call.to,
      data: call.data,
      value: call.value,
      gas,
      maxFeePerGas,
      maxPriorityFeePerGas,
    });
    const maxFee = gas * maxFeePerGas + dataFee;
    const oldFee = maxFeeOf(latest);
    await this.#checkBalance(original.chainKey, wallet, call.value, maxFee);

    this.#trace("limits");
    const stepUp = this.#replacementLimits(original, cancel, maxFee);

    this.#trace("confirm");
    const fields: ApprovedFields = {
      chainId,
      from: call.from,
      to: call.to,
      value: call.value,
      data: call.data,
      gas,
      maxFeePerGas,
      maxPriorityFeePerGas,
    };
    const authorization = await this.#o.broker.authorize({
      runId: original.runId ?? undefined,
      chain: original.chainKey,
      title: cancel ? `Cancel: ${original.summary.title}` : `Speed up: ${original.summary.title}`,
      lines: [
        ...(cancel
          ? [
              [
                "Sends",
                `${coins(original.chainKey, 0n)} to the same wallet, at the same nonce`,
              ] as const,
            ]
          : original.summary.lines),
        ["Replaces", latest.hash],
        [
          "Network fee (at most)",
          `${coins(original.chainKey, maxFee)} (was ${coins(original.chainKey, oldFee)})`,
        ],
        ...this.#sentThrough(original.chainKey),
      ],
      digest: digestOf(fields),
      stepUp,
      nonce: original.nonce,
    });
    if (authorization === undefined) {
      throw new PreflightError("confirm", "rejected", "Not approved, so nothing was replaced.");
    }

    return this.#o.nonces.exclusive(chainId, call.from, async () => {
      // It may have landed while the dialog was open.
      if ((await chain.minedNonce(original.chainKey, original.from)) > original.nonce) {
        throw new HiloError(
          "node-failed",
          "The transaction landed meanwhile; nothing was replaced.",
        );
      }
      // Never compete with another transaction of ours that holds the same nonce.
      const familyIds = new Set(
        store
          .family(original.id)
          .map(evmTx)
          .map((tx) => tx.id),
      );
      if (
        store.atNonce(original.from, chainId, original.nonce).some((tx) => !familyIds.has(tx.id))
      ) {
        throw new HiloError(
          "node-failed",
          "Another transaction from this wallet uses this nonce now, so nothing was replaced.",
        );
      }
      this.#limitsStill(authorization, this.#replacementLimits(original, cancel, maxFee));
      if (!cancel) {
        await this.#simulateAgain(original.chainKey, call);
      }
      this.#beforeSigning({});
      this.#trace("sign");
      const keystore = this.#o.vaults.forChain(original.chainKey);
      const raw = keystore.signTransaction(wallet.index, call.from, authorization, {
        type: "eip1559",
        chainId,
        nonce: original.nonce,
        to: call.to,
        value: call.value,
        data: call.data,
        gas,
        maxFeePerGas,
        maxPriorityFeePerGas,
      });
      this.#trace("journal");
      const signed = store.recordSigned({
        runId: original.runId ?? undefined,
        stepKey: original.stepKey ?? undefined,
        seq: original.seq,
        purpose: kind,
        chainKey: original.chainKey,
        chainId,
        walletId: original.walletId,
        from: call.from,
        nonce: original.nonce,
        hash: keccak256(raw),
        raw,
        fields: {
          to: call.to,
          value: call.value.toString(),
          data: call.data,
          gas: gas.toString(),
          maxFeePerGas: maxFeePerGas.toString(),
          maxPriorityFeePerGas: maxPriorityFeePerGas.toString(),
          ...(dataFee === 0n ? {} : { dataFee: dataFee.toString() }),
        },
        summary: {
          title: cancel ? `Cancel: ${original.summary.title}` : original.summary.title,
          lines: original.summary.lines,
          ...(original.summary.meta === undefined ? {} : { meta: original.summary.meta }),
        },
        replaces: latest.id,
        // Only one of them lands: what it can cost above the one it replaces.
        spends: maxFee > oldFee ? [{ token: "native", amount: maxFee - oldFee }] : [],
      });
      this.#o.onChange?.(signed.id);
      this.#trace("broadcast");
      await this.#broadcast(signed, true);
      return signed;
    });
  }

  #walletOf(tx: EvmTxRow): WalletOfIntent {
    const wallet = this.#o.wallets(tx.walletId);
    if (wallet === undefined) {
      throw new HiloError("unknown-wallet", "The wallet of this transaction is no longer known.");
    }
    return wallet;
  }

  #setState(id: string, state: TxState): void {
    this.#o.store.setState(id, state);
    this.#o.onChange?.(id);
  }

  #trace(stage: Stage): void {
    this.#o.trace?.(stage);
    for (const observer of this.#observers) {
      observer(stage);
    }
  }

  /**
   * Mainnet moves while a dialog is open: what was simulated then is simulated again right before
   * the key is used (ADR-0028 §B4).
   */
  async #simulateAgain(chainKey: string, call: CallRequest): Promise<void> {
    if (!onMainnet(chainKey)) {
      return;
    }
    this.#trace("simulate");
    try {
      await this.#o.chain.simulate(chainKey, call);
    } catch (error) {
      if (error instanceof RevertedError) {
        throw new PreflightError(
          "simulate",
          "rejected",
          `It would fail now: ${error.reason}. Prices or balances changed while the dialog was open. Nothing was sent.`,
        );
      }
      throw error;
    }
  }

  /** On mainnet, who sees the transaction before it lands. */
  #sentThrough(chainKey: string): (readonly [string, string])[] {
    const route = this.#o.chain.sentThrough?.(chainKey);
    return route === undefined ? [] : [["Sent through", route]];
  }

  /** Returns the chain ID. Refuses networks this runner may not write to, and bad addresses. */
  #validate(intent: {
    chainKey: string;
    wallet: WalletOfIntent;
    to: Address;
    value: bigint;
  }): number {
    const chain = findChain(intent.chainKey);
    if (chain?.family !== "evm") {
      throw new PreflightError(
        "validate",
        "bad-value",
        `Unknown EVM network "${intent.chainKey}".`,
      );
    }
    const refusal = networkRefusal(chain, this.#o);
    if (refusal !== undefined) {
      throw new PreflightError("validate", "bad-value", refusal);
    }
    const wrongVault = vaultRefusal(intent.wallet, chain);
    if (wrongVault !== undefined) {
      throw new PreflightError("validate", "bad-value", wrongVault);
    }
    if (!isAddress(intent.to, { strict: false })) {
      throw new PreflightError(
        "validate",
        "bad-value",
        `"${String(intent.to)}" is not an address.`,
      );
    }
    if (intent.value < 0n) {
      throw new PreflightError("validate", "bad-value", "An amount cannot be negative.");
    }
    if (this.#o.killSwitch.tripped) {
      throw new PreflightError(
        "validate",
        "killed",
        `The kill switch is on: ${this.#o.killSwitch.reason ?? "nothing is sent"}.`,
      );
    }
    return chain.chainId;
  }

  async #checkBalance(
    chainKey: string,
    wallet: WalletOfIntent,
    value: bigint,
    maxFee: bigint,
  ): Promise<void> {
    const needed = value + maxFee;
    const balance = await this.#o.chain.nativeBalance(chainKey, wallet.address);
    if (balance < needed) {
      throw new PreflightError(
        "gas",
        "insufficient-funds",
        `${wallet.label} has ${coins(chainKey, balance)}, but this needs up to ${coins(chainKey, needed)} (amount plus network fee). Add funds and try again.`,
      );
    }
  }

  #limits(
    intent: WriteIntent,
    chainId: number,
    maxFee: bigint,
    preauthorized = false,
  ): string | undefined {
    if (intent.approval !== undefined && intent.approval.amount >= UNLIMITED) {
      return "This approval is unlimited: the spender could take every token of this kind.";
    }
    const checked = [...intent.spends, ...(intent.approval === undefined ? [] : [intent.approval])];
    return this.#o.limits.check(intent.wallet.address, chainId, checked, intent.describe, {
      fee: { amount: maxFee, text: coins(intent.chainKey, maxFee) },
      preauthorized,
    }).stepUp;
  }

  /**
   * A Speed up sends what its original counted (still in the ledger, so left out of the total
   * once); a Cancel sends nothing.
   */
  #replacementLimits(original: EvmTxRow, cancel: boolean, maxFee: bigint): string | undefined {
    if (cancel) {
      return undefined;
    }
    // The fee is counted apart from what the transaction sends.
    const spends = [...this.#o.store.spendsOf(original.id)];
    const fee = spends.findLastIndex(
      ({ token, amount }) => token === "native" && amount === maxFeeOf(original),
    );
    if (fee >= 0) {
      spends.splice(fee, 1);
    }
    return this.#o.limits.check(
      original.from,
      original.chainId,
      spends,
      (spend) =>
        spend.token === "native"
          ? coins(original.chainKey, spend.amount)
          : `${spend.amount.toString()} (raw units) of ${spend.token}`,
      { replacing: original.id, fee: { amount: maxFee, text: coins(original.chainKey, maxFee) } },
    ).stepUp;
  }

  /** Refuses to sign when the limits now need the password but the approval was only a click. */
  #limitsStill(authorization: Authorization, stepUp: string | undefined, permit?: Permit): void {
    const overridden = permit?.overridesLimits === true;
    if (stepUp !== undefined && authorization.level !== "step-up" && !overridden) {
      throw new PreflightError(
        "limits",
        "rejected",
        `${stepUp} Other transactions were approved while this one waited, so nothing was sent. Run it again to approve it with your vault password.`,
      );
    }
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
   * Sends signed bytes. Only the first send of a row can find it refused (and free its nonce and
   * its spends): after a send with no answer, a refusal may only mean it already landed. Returns why
   * nobody knows whether the network took them, if so.
   */
  async #broadcast(tx: EvmTxRow, first: boolean): Promise<unknown> {
    try {
      await this.#o.chain.broadcast(tx.chainKey, tx.raw);
      if (tx.state === "signed") {
        this.#setState(tx.id, "broadcast");
      }
    } catch (error) {
      if (first && tx.state === "signed" && error instanceof RefusedError) {
        // Never accepted by any node, so it can never land: its nonce is free again.
        this.#setState(tx.id, "refused");
        throw new PreflightError("broadcast", "rpc", `${error.message} Nothing was sent.`);
      }
      // Unknown (e.g. the RPC timed out): it may have arrived. Kept as signed; waiting re-sends it.
      return error;
    }
    return undefined;
  }

  /** Sending nothing to yourself costs 21,000 gas, except where data is paid in gas (Arbitrum). */
  async #cancelGas(chainKey: string, call: CallRequest): Promise<bigint> {
    const estimate = await this.#o.chain.estimateGas(chainKey, call);
    return estimate <= CANCEL_GAS
      ? CANCEL_GAS
      : (estimate * (100n + gasMarginPct(chainKey))) / 100n;
  }

  async #waitConfirmations(chainKey: string, receipt: Receipt, origin: Waiting): Promise<void> {
    const wanted = receipt.blockNumber + BigInt(Math.max(origin.confirmations, 1)) - 1n;
    const patience = new Patience();
    for (;;) {
      try {
        if ((await this.#o.chain.blockNumber(chainKey)) >= wanted) {
          return;
        }
        patience.answered();
      } catch (error) {
        patience.failed(error);
      }
      await sleep(this.#o.pollMs ?? 1_000, origin.signal);
    }
  }

  #landed(
    family: readonly EvmTxRow[],
    landed: EvmTxRow,
    receipt: Receipt,
    origin: Waiting,
  ): Settled {
    const { store } = this.#o;
    for (const tx of family) {
      if (tx.id !== landed.id && tx.state !== "refused") {
        this.#setState(tx.id, "replaced");
      }
    }
    if (landed.purpose === "cancel") {
      this.#setState(landed.id, "cancelled");
      store.dropSpends(family.map((tx) => tx.id));
      const reason =
        "You cancelled this transaction: an empty transfer to the same wallet took its place.";
      origin.report?.failed(landed, reason);
      throw new HiloError("cancelled", reason);
    }
    if (receipt.status === "reverted") {
      this.#setState(landed.id, "failed");
      const reason =
        "The transaction was mined but reverted. It paid the network fee and changed nothing else.";
      origin.report?.failed(landed, reason);
      throw new PreflightError("receipt", "node-failed", reason);
    }
    this.#setState(landed.id, "confirmed");
    origin.report?.confirmed(landed);
    return { tx: evmTx(store.require(landed.id)), receipt };
  }
}
