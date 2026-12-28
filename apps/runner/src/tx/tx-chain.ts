import {
  ChainError,
  RevertedError,
  maxDataFee,
  paidDataFee,
  type ChainClients,
  type DataFeeRequest,
} from "@hilo/chain";
import { keccak256, type Address, type Hex } from "viem";
import { assertKnownNetwork } from "./known-network";

/** A node looked at the bytes and turned them down, so this send passed nothing on. */
export class RefusedError extends ChainError {}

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

/**
 * Answers that prove a node looked at the bytes and turned them down. Only these free the nonce and
 * the limits, so that a step may sign again. Any other error (a timeout behind the provider, "internal
 * error", a full mempool) may come after the bytes were passed on. "Nonce too low" is not here either:
 * it is also the answer when a provider sends the same bytes twice and the first already landed.
 */
const REFUSALS = [
  /insufficient funds/i,
  /underpriced/i,
  /intrinsic gas/i,
  /(exceeds|exceeded).{0,12}block gas limit/i,
  /(max )?fee per gas (less than|lower than|is less than).{0,12}base ?fee/i,
  /priority fee per gas higher than max fee/i,
  /fee .{0,40}exceeds the configured cap/i,
  /invalid (sender|signature|chain ?id)/i,
  /transaction type not supported/i,
  /nonce too high/i,
];

/** The node's own words, without the RPC URL viem would quote. */
function nodeSaid(error: unknown): string {
  return error instanceof Error && "details" in error && typeof error.details === "string"
    ? error.details.replace(/https?:\/\/\S+/g, "[url]").slice(0, 160)
    : "no details";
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
    assertKnownNetwork(chainKey);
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
      const said = nodeSaid(error);
      if (REFUSALS.some((refusal) => refusal.test(said))) {
        throw new RefusedError(`The network refused the transaction (${said}).`);
      }
      // The bytes may have arrived: this is not a refusal, and the caller keeps waiting for them.
      throw new ChainError(`The network did not confirm that it took the transaction (${said}).`);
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

  /** Never viem's copy, which a clock that is set back would keep from expiring. */
  blockNumber(chainKey: string): Promise<bigint> {
    return this.chains.rpc(chainKey, "reading the block number", (client) =>
      client.getBlockNumber({ cacheTime: 0 }),
    );
  }
}
