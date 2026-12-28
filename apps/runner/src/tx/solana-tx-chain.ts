import { ChainError, SolanaClients } from "@hilo/chain";
import {
  address,
  isSolanaError,
  type Base64EncodedWireTransaction,
  type Blockhash,
  type Signature,
} from "@solana/kit";
import { assertKnownNetwork } from "./known-network";

export interface RecentBlockhash {
  readonly blockhash: Blockhash;
  /** After this block height, a transaction with this blockhash can never land. */
  readonly lastValidBlockHeight: bigint;
}

/** What a transaction changes for its fee payer. */
export interface WalletChanges {
  /** Network fee in lamports (base and priority), already left out of `sol`. */
  readonly fee: bigint;
  /** Lamports gained (positive) or lost, apart from the fee. Account rent is in here. */
  readonly sol: bigint;
  /** Per mint: raw units gained or lost over all of the wallet's token accounts. */
  readonly tokens: ReadonlyMap<string, { readonly raw: bigint; readonly decimals: number }>;
}

export interface SolanaSimulation {
  /** Why it would fail, in words. Undefined when it would succeed. */
  readonly failure: string | undefined;
  readonly units: bigint;
  readonly changes: WalletChanges;
}

export interface SolanaStatus {
  readonly commitment: "processed" | "confirmed" | "finalized";
  /** It landed but its instructions failed: only the fee was paid. */
  readonly failure: string | undefined;
}

/** The network refused the bytes before accepting them, so they were never passed on. */
export class SolanaRefusedError extends ChainError {}

/** What the Solana pipeline needs from a network. The real one wraps Kit; tests pass their own. */
export interface SolanaTxChain {
  latestBlockhash(chainKey: string): Promise<RecentBlockhash>;
  /**
   * Runs the unsigned transaction against the current state. `replaceBlockhash` lets the node use
   * its own; without it, the transaction's blockhash must be valid too.
   */
  simulate(
    chainKey: string,
    wire: string,
    payer: string,
    replaceBlockhash: boolean,
  ): Promise<SolanaSimulation>;
  /** Recent priority fees paid for these accounts, in micro-lamports per compute unit. */
  priorityFees(chainKey: string, accounts: readonly string[]): Promise<bigint[]>;
  /** On mainnet, who sees a transaction before it lands, in words. */
  sentThrough?(chainKey: string): string | undefined;
  /** Sends signed bytes. "Already processed" counts as sent. */
  broadcast(chainKey: string, wire: string): Promise<void>;
  status(chainKey: string, signature: string): Promise<SolanaStatus | undefined>;
  accountExists(chainKey: string, account: string): Promise<boolean>;
  /** Height of the newest finalized block: below it, nothing can change any more. */
  finalizedHeight(chainKey: string): Promise<bigint>;
  /** Runs unsigned transactions in order, each on top of the ones before it. */
  simulateBundle(chainKey: string, wires: readonly string[]): Promise<string | undefined>;
  /** Sends signed transactions to land together or not at all. */
  sendBundle(chainKey: string, wires: readonly string[]): Promise<void>;
  /** What a landed transaction changed, once the node can tell. */
  changes(chainKey: string, signature: string, payer: string): Promise<WalletChanges | undefined>;
}

interface TokenBalance {
  readonly mint: string;
  readonly owner?: string;
  readonly uiTokenAmount: { readonly amount: string; readonly decimals: number };
}

export interface BalanceReport {
  readonly fee: bigint | null;
  readonly preBalances: readonly bigint[] | null;
  readonly postBalances: readonly bigint[] | null;
  readonly preTokenBalances?: readonly TokenBalance[] | null;
  readonly postTokenBalances?: readonly TokenBalance[] | null;
}

/** The fee payer is always account 0; token balances name their owner. */
export function walletChanges(report: BalanceReport, payer: string): WalletChanges {
  const before = report.preBalances?.[0];
  const after = report.postBalances?.[0];
  const { fee, preTokenBalances, postTokenBalances } = report;
  if (
    before === undefined ||
    after === undefined ||
    fee === null ||
    !Array.isArray(preTokenBalances) ||
    !Array.isArray(postTokenBalances)
  ) {
    throw new ChainError(
      "This Solana RPC does not report balance changes, which Hilo needs to check a transaction. Use another RPC.",
    );
  }
  const tokens = new Map<string, { raw: bigint; decimals: number }>();
  const add = (balances: readonly TokenBalance[], sign: bigint): void => {
    for (const { mint, owner, uiTokenAmount } of balances) {
      if (owner === payer) {
        const raw = (tokens.get(mint)?.raw ?? 0n) + sign * BigInt(uiTokenAmount.amount);
        tokens.set(mint, { raw, decimals: uiTokenAmount.decimals });
      }
    }
  };
  add(preTokenBalances as readonly TokenBalance[], -1n);
  add(postTokenBalances as readonly TokenBalance[], 1n);
  for (const [mint, { raw }] of tokens) {
    if (raw === 0n) {
      tokens.delete(mint);
    }
  }
  return { fee, sol: after - before + fee, tokens };
}

function text(value: unknown): string {
  return JSON.stringify(value, (_, inner: unknown) =>
    typeof inner === "bigint" ? inner.toString() : inner,
  );
}

const KNOWN_FAILURES: Readonly<Record<string, string>> = {
  AccountNotFound: "the wallet has no SOL on this network to pay the fee",
  InsufficientFundsForFee: "the wallet has too little SOL to pay the network fee",
  InsufficientFundsForRent:
    "an account would be left with less SOL than the network's minimum (rent). Send a little more, or leave more in the wallet",
  BlockhashNotFound: "its blockhash is no longer valid",
  AlreadyProcessed: "it was already processed",
};

/** A transaction error in words, with the program's own explanation when it logged one. */
export function failureText(error: unknown, logs: readonly string[] | null | undefined): string {
  const name = typeof error === "string" ? error : Object.keys(error ?? {})[0];
  const known = name === undefined ? undefined : KNOWN_FAILURES[name];
  if (known !== undefined) {
    return known;
  }
  const said = logs
    ?.find((line) => /insufficient|error/i.test(line) && !line.startsWith("Program return"))
    ?.replace(/^Program log: /, "");
  const detail = text(error);
  return (said === undefined ? detail : `${said} (${detail})`)
    .replace(/https?:\/\/\S+/g, "[url]")
    .slice(0, 240);
}

/** JSON-RPC codes by which a node refuses a transaction without passing it on. */
const REFUSALS: ReadonlySet<number> = new Set([
  -32002, // failed verification or preflight
  -32003, // bad signature
  -32600, // invalid request
  -32602, // invalid params, e.g. too large
]);

export class KitSolanaTxChain implements SolanaTxChain {
  constructor(private readonly clients: SolanaClients) {}

  sentThrough(chainKey: string): string | undefined {
    return this.clients.sentThrough(chainKey);
  }

  latestBlockhash(chainKey: string): Promise<RecentBlockhash> {
    return this.clients.rpc(chainKey, "reading the latest blockhash", async (rpc) => {
      const { value } = await rpc
        .getLatestBlockhash({ commitment: "confirmed" })
        .send(SolanaClients.timeout());
      return value;
    });
  }

  simulate(
    chainKey: string,
    wire: string,
    payer: string,
    replaceBlockhash: boolean,
  ): Promise<SolanaSimulation> {
    return this.clients.rpc(chainKey, "simulating the transaction", async (rpc) => {
      const { value } = await rpc
        .simulateTransaction(wire as Base64EncodedWireTransaction, {
          encoding: "base64",
          commitment: "confirmed",
          sigVerify: false,
          replaceRecentBlockhash: replaceBlockhash,
        })
        .send(SolanaClients.timeout());
      const failure = value.err === null ? undefined : failureText(value.err, value.logs);
      return {
        failure,
        units: value.unitsConsumed ?? 0n,
        changes:
          // A failed simulation may come without balances, and they would mean nothing.
          failure === undefined
            ? walletChanges(value, payer)
            : { fee: 0n, sol: 0n, tokens: new Map() },
      };
    });
  }

  priorityFees(chainKey: string, accounts: readonly string[]): Promise<bigint[]> {
    return this.clients.rpc(chainKey, "reading priority fees", async (rpc) => {
      // The RPC takes at most 128 accounts.
      const fees = await rpc
        .getRecentPrioritizationFees(accounts.slice(0, 128).map((account) => address(account)))
        .send(SolanaClients.timeout());
      return fees.map((fee) => fee.prioritizationFee);
    });
  }

  async broadcast(chainKey: string, wire: string): Promise<void> {
    assertKnownNetwork(chainKey);
    const rpc = await this.clients.sender(chainKey);
    try {
      // Already simulated, and the pipeline re-sends on its own: no preflight, no node retries.
      await rpc
        .sendTransaction(wire as Base64EncodedWireTransaction, {
          encoding: "base64",
          skipPreflight: true,
          maxRetries: 0n,
        })
        .send(SolanaClients.timeout());
    } catch (error) {
      if (isSolanaError(error)) {
        const cause = error.cause instanceof Error ? error.cause.message : "";
        if (/already.{0,6}processed/i.test(`${error.message} ${cause} ${text(error.context)}`)) {
          return;
        }
        if (REFUSALS.has(error.context.__code)) {
          throw new SolanaRefusedError("The network refused the transaction.");
        }
      }
      // Kit's errors can quote the RPC URL, which may hold an API key.
      throw new ChainError("The network did not answer while sending the transaction.");
    }
  }

  status(chainKey: string, signature: string): Promise<SolanaStatus | undefined> {
    return this.clients.rpc(chainKey, "looking up the transaction", async (rpc) => {
      const { value } = await rpc
        .getSignatureStatuses([signature as Signature], { searchTransactionHistory: true })
        .send(SolanaClients.timeout());
      const found = value[0];
      if (found === null || found === undefined) {
        return undefined;
      }
      return {
        // Old transactions come without one: the history only keeps finalized transactions.
        commitment: found.confirmationStatus ?? "finalized",
        failure: found.err === null ? undefined : failureText(found.err, undefined),
      };
    });
  }

  /** Why it would fail, or undefined. */
  async simulateBundle(chainKey: string, wires: readonly string[]): Promise<string | undefined> {
    const noAccounts = wires.map(() => null);
    const { result, error } = await this.clients.bundleCall(chainKey, "simulateBundle", [
      { encodedTransactions: wires },
      {
        // Not signed yet.
        skipSigVerify: true,
        replaceRecentBlockhash: true,
        preExecutionAccountsConfigs: noAccounts,
        postExecutionAccountsConfigs: noAccounts,
      },
    ]);
    if (error !== undefined) {
      return error.slice(0, 240);
    }
    const { value } = (result ?? {}) as {
      value?: {
        summary?: unknown;
        transactionResults?: readonly { err?: unknown; logs?: readonly string[] | null }[];
      };
    };
    const results = value?.transactionResults ?? [];
    const at = results.findIndex(({ err }) => err !== null && err !== undefined);
    if (at >= 0) {
      return `transaction ${String(at + 1)}: ${failureText(results[at]?.err, results[at]?.logs)}`;
    }
    // Never take an answer nobody understands for a success.
    return value?.summary === "succeeded" && results.length === wires.length
      ? undefined
      : `the network answered ${text(value?.summary ?? null).slice(0, 200)}`;
  }

  async sendBundle(chainKey: string, wires: readonly string[]): Promise<void> {
    assertKnownNetwork(chainKey);
    const { error } = await this.clients.bundleCall(chainKey, "sendBundle", [
      wires,
      { encoding: "base64" },
    ]);
    if (error !== undefined && !/already.{0,6}processed/i.test(error)) {
      throw new SolanaRefusedError(`The bundle was refused: ${error.slice(0, 240)}`);
    }
  }

  accountExists(chainKey: string, account: string): Promise<boolean> {
    return this.clients.accountExists(chainKey, account);
  }

  finalizedHeight(chainKey: string): Promise<bigint> {
    return this.clients.rpc(chainKey, "reading the block height", (rpc) =>
      rpc.getBlockHeight({ commitment: "finalized" }).send(SolanaClients.timeout()),
    );
  }

  changes(chainKey: string, signature: string, payer: string): Promise<WalletChanges | undefined> {
    return this.clients.rpc(chainKey, "reading the transaction", async (rpc) => {
      const found = await rpc
        .getTransaction(signature as Signature, {
          encoding: "json",
          commitment: "confirmed",
          maxSupportedTransactionVersion: 0,
        })
        .send(SolanaClients.timeout());
      const meta = found?.meta;
      return meta === null || meta === undefined ? undefined : walletChanges(meta, payer);
    });
  }
}
