import {
  ChainError,
  RevertedError,
  maxDataFee,
  paidDataFee,
  type ChainClients,
  type DataFeeRequest,
} from "@hilo/chain";
import {
  BaseError,
  HttpRequestError,
  SocketClosedError,
  TimeoutError,
  WebSocketRequestError,
  keccak256,
  type Address,
  type Hex,
} from "viem";
import { assertMaySendOn } from "./mainnet-lock";

export interface CallRequest {
  readonly from: Address;
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
}

export interface Fees {
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
  readonly baseFeePerGas: bigint;
}

export interface Receipt {
  readonly status: "success" | "reverted";
  readonly blockNumber: bigint;
  /** What the sender paid the network: gas, and on the OP Stack the data fee. */
  readonly fee: bigint;
}

/** What the pipeline needs from a network. The real one wraps viem; tests may pass their own. */
export interface TxChain {
  /** eth_call of the exact transaction. Throws RevertedError with the reason. */
  simulate(chainKey: string, call: CallRequest): Promise<void>;
  estimateGas(chainKey: string, call: CallRequest): Promise<bigint>;
  fees(chainKey: string): Promise<Fees>;
  /** The most it should pay for its data, on top of gas: 0 except on the OP Stack. */
  dataFee(chainKey: string, tx: DataFeeRequest): Promise<bigint>;
  nativeBalance(chainKey: string, address: Address): Promise<bigint>;
  /** Nonce counting pending transactions. */
  pendingNonce(chainKey: string, address: Address): Promise<number>;
  /** Nonce counting only mined transactions. */
  minedNonce(chainKey: string, address: Address): Promise<number>;
  /** On mainnet, who sees a transaction before it lands, in words. */
  sentThrough?(chainKey: string): string | undefined;
  /** Sends signed bytes. "Already known" counts as sent. */
  broadcast(chainKey: string, raw: Hex): Promise<void>;
  receipt(chainKey: string, hash: Hex): Promise<Receipt | undefined>;
  /** Whether the node knows the transaction (mempool or mined). */
  known(chainKey: string, hash: Hex): Promise<boolean>;
  blockNumber(chainKey: string): Promise<bigint>;
}

/** The node already has these bytes: sending them again changed nothing. */
function alreadyKnown(error: unknown): boolean {
  const text =
    error instanceof Error
      ? `${error.message} ${error.cause instanceof Error ? error.cause.message : ""}`
      : "";
  return /already known|known transaction|already imported/i.test(text);
}

/** No answer from the node (timeout, connection lost): unlike a refusal, the outcome is unknown. */
function noAnswer(error: unknown): boolean {
  const unanswered = (cause: unknown): boolean =>
    cause instanceof HttpRequestError ||
    cause instanceof TimeoutError ||
    cause instanceof SocketClosedError ||
    cause instanceof WebSocketRequestError;
  return error instanceof BaseError ? error.walk(unanswered) !== null : false;
}

/** How long a transaction sent through a protected RPC may stay unseen before it is sent again. */
const HIDDEN_RESEND_MS = 60_000;

export class ViemTxChain implements TxChain {
  /** What went through a protected RPC, and when: other nodes cannot see it until it lands. */
  readonly #hidden = new Map<Hex, number>();

  constructor(
    private readonly chains: ChainClients,
    private readonly now: () => number = Date.now,
  ) {}

  sentThrough(chainKey: string): string | undefined {
    return this.chains.sentThrough(chainKey);
  }

  async simulate(chainKey: string, call: CallRequest): Promise<void> {
    await this.chains.rpc(chainKey, "simulating the transaction", (client) =>
      client.call({ account: call.from, to: call.to, data: call.data, value: call.value }),
    );
  }

  estimateGas(chainKey: string, call: CallRequest): Promise<bigint> {
    return this.chains.rpc(chainKey, "estimating gas", (client) =>
      client.estimateGas({ account: call.from, to: call.to, data: call.data, value: call.value }),
    );
  }

  fees(chainKey: string): Promise<Fees> {
    return this.chains.rpc(chainKey, "reading network fees", async (client) => {
      const [block, priority] = await Promise.all([
        client.getBlock({ blockTag: "latest" }),
        client.estimateMaxPriorityFeePerGas(),
      ]);
      const base = block.baseFeePerGas ?? 0n;
      // Room for the base fee to double before the transaction is underpriced.
      return {
        baseFeePerGas: base,
        maxPriorityFeePerGas: priority,
        maxFeePerGas: base * 2n + priority,
      };
    });
  }

  dataFee(chainKey: string, tx: DataFeeRequest): Promise<bigint> {
    return this.chains.rpc(chainKey, "reading the data fee", (client) =>
      maxDataFee(chainKey, client, tx),
    );
  }

  nativeBalance(chainKey: string, address: Address): Promise<bigint> {
    return this.chains.rpc(chainKey, "reading a balance", (client) =>
      client.getBalance({ address }),
    );
  }

  pendingNonce(chainKey: string, address: Address): Promise<number> {
    return this.chains.rpc(chainKey, "reading the nonce", (client) =>
      client.getTransactionCount({ address, blockTag: "pending" }),
    );
  }

  minedNonce(chainKey: string, address: Address): Promise<number> {
    return this.chains.rpc(chainKey, "reading the nonce", (client) =>
      client.getTransactionCount({ address, blockTag: "latest" }),
    );
  }

  async broadcast(chainKey: string, raw: Hex): Promise<void> {
    assertMaySendOn(chainKey);
    const { client, hidden } = await this.chains.sender(chainKey);
    try {
      if (hidden) {
        this.#hidden.set(keccak256(raw), this.now());
      }
      await client.sendRawTransaction({ serializedTransaction: raw });
    } catch (error) {
      if (alreadyKnown(error)) {
        return;
      }
      if (error instanceof RevertedError || error instanceof ChainError) {
        throw error;
      }
      if (noAnswer(error)) {
        // The bytes may have arrived: this is not a refusal, and the caller keeps waiting for them.
        throw new ChainError("The network did not answer while sending the transaction.");
      }
      // The node's own reason (e.g. "nonce too low", "replacement transaction underpriced"),
      // without the RPC URL viem would quote.
      const details =
        error instanceof Error && "details" in error && typeof error.details === "string"
          ? error.details.replace(/https?:\/\/\S+/g, "[url]").slice(0, 160)
          : "no details";
      throw new ChainError(`The network refused the transaction (${details}).`);
    }
  }

  receipt(chainKey: string, hash: Hex): Promise<Receipt | undefined> {
    return this.chains.rpc(chainKey, "reading a receipt", async (client) => {
      try {
        const receipt = await client.getTransactionReceipt({ hash });
        return {
          status: receipt.status,
          blockNumber: receipt.blockNumber,
          fee: receipt.gasUsed * receipt.effectiveGasPrice + paidDataFee(receipt),
        };
      } catch (error) {
        if (error instanceof Error && error.name === "TransactionReceiptNotFoundError") {
          return undefined;
        }
        throw error;
      }
    });
  }

  known(chainKey: string, hash: Hex): Promise<boolean> {
    return this.chains.rpc(chainKey, "looking up a transaction", async (client) => {
      try {
        await client.getTransaction({ hash });
        return true;
      } catch (error) {
        if (error instanceof Error && error.name === "TransactionNotFoundError") {
          // A protected RPC keeps it to itself; it is sent there again only after a while.
          return this.now() - (this.#hidden.get(hash) ?? -Infinity) < HIDDEN_RESEND_MS;
        }
        throw error;
      }
    });
  }

  blockNumber(chainKey: string): Promise<bigint> {
    return this.chains.rpc(chainKey, "reading the block number", (client) =>
      client.getBlockNumber(),
    );
  }
}
