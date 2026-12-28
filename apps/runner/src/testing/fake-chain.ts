import { RevertedError } from "@hilo/chain";
import { keccak256, parseTransaction, type Address, type Hex } from "viem";
import type { CallRequest, Fees, Receipt, TxChain } from "../tx/tx-chain";

/**
 * An in-memory chain for pipeline tests: records every call, mines each broadcast at once (unless
 * `autoMine` is off), and can be told to revert or to be short of funds.
 */
export class FakeChain implements TxChain {
  readonly calls: string[] = [];
  readonly sent: Hex[] = [];
  revert: string | undefined;
  balance = 10n ** 20n;
  /** What the network charges for data on top of gas (the OP Stack). */
  dataFeeWei = 0n;
  autoMine = true;
  /** Thrown by the next broadcast, which then does not reach the node. */
  failNextBroadcast: Error | undefined;
  /** Thrown by the broadcasts after that, in order (each one does not reach the node). */
  readonly failBroadcasts: Error[] = [];
  /** Receipt lookups that answer "none yet" although mined: an RPC node that lags behind. */
  hideReceiptLookups = 0;
  /** Thrown by receipt lookups, in order: an RPC that is down for a moment. */
  readonly failReceipts: Error[] = [];
  #block = 1n;
  /** What the node holds: sent and not forgotten. */
  readonly #pool = new Set<Hex>();
  readonly #receipts = new Map<Hex, Receipt>();
  /** One wallet's mined nonce: these tests send from one wallet. */
  #mined = 0;

  simulate(_chainKey: string, _call: CallRequest): Promise<void> {
    this.calls.push("simulate");
    return this.revert === undefined
      ? Promise.resolve()
      : Promise.reject(new RevertedError(this.revert));
  }

  estimateGas(): Promise<bigint> {
    this.calls.push("estimateGas");
    return Promise.resolve(21_000n);
  }

  fees(): Promise<Fees> {
    return Promise.resolve({
      baseFeePerGas: 1_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      maxFeePerGas: 3_000_000_000n,
    });
  }

  dataFee(): Promise<bigint> {
    return Promise.resolve(this.dataFeeWei);
  }

  nativeBalance(): Promise<bigint> {
    return Promise.resolve(this.balance);
  }

  pendingNonce(_chainKey: string, _address: Address): Promise<number> {
    const nonces = this.sent.map((raw) => (parseTransaction(raw).nonce ?? 0) + 1);
    return Promise.resolve(Math.max(this.#mined, ...nonces));
  }

  minedNonce(_chainKey: string, _address: Address): Promise<number> {
    return Promise.resolve(this.#mined);
  }

  broadcast(_chainKey: string, raw: Hex): Promise<void> {
    this.calls.push("broadcast");
    const failure = this.failNextBroadcast ?? this.failBroadcasts.shift();
    if (failure !== undefined) {
      this.failNextBroadcast = undefined;
      return Promise.reject(failure);
    }
    this.sent.push(raw);
    this.#pool.add(keccak256(raw));
    if (this.autoMine) {
      this.mine(raw);
    }
    return Promise.resolve();
  }

  /** Mines one sent transaction, by its bytes. */
  mine(raw: Hex): void {
    this.#block += 1n;
    this.#receipts.set(keccak256(raw), {
      status: "success",
      blockNumber: this.#block,
      fee: 21_000n,
    });
    this.#mined = Math.max(this.#mined, (parseTransaction(raw).nonce ?? 0) + 1);
  }

  receipt(_chainKey: string, hash: Hex): Promise<Receipt | undefined> {
    const failure = this.failReceipts.shift();
    if (failure !== undefined) {
      return Promise.reject(failure);
    }
    if (this.hideReceiptLookups > 0) {
      this.hideReceiptLookups -= 1;
      return Promise.resolve(undefined);
    }
    return Promise.resolve(this.#receipts.get(hash));
  }

  known(_chainKey: string, hash: Hex): Promise<boolean> {
    return Promise.resolve(this.#pool.has(hash) || this.#receipts.has(hash));
  }

  /** The node drops everything pending (a restart, an evicted mempool). */
  forgetPending(): void {
    this.#pool.clear();
  }

  blockNumber(): Promise<bigint> {
    return Promise.resolve(this.#block);
  }
}
