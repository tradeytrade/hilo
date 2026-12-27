import type { Blockhash } from "@solana/kit";
import type {
  RecentBlockhash,
  SolanaSimulation,
  SolanaStatus,
  SolanaTxChain,
  WalletChanges,
} from "../tx/solana-tx-chain";

const NOTHING: WalletChanges = { fee: 5_000n, sol: 0n, tokens: new Map() };

/**
 * An in-memory Solana network for pipeline tests. Every broadcast lands at once unless `land` is
 * off; blocks only pass when a test moves `height`.
 */
export class FakeSolanaChain implements SolanaTxChain {
  readonly calls: string[] = [];
  /** Wire transactions received, resends included. */
  readonly sent: string[] = [];
  /** What each simulation reports, in order; the last one repeats. */
  simulations: Partial<SolanaSimulation>[] = [{}];
  fees: bigint[] = [];
  land = true;
  /** The instructions fail once it lands. */
  landedFailure: string | undefined;
  height = 100n;
  /** Thrown by the next broadcasts, in order. */
  readonly failBroadcasts: Error[] = [];
  /** Replaces the fork's synthetic blockhash prefix, to imitate a misconfigured RPC. */
  blockhash: string | undefined;
  /** Accounts that exist, for transactions the network no longer remembers. */
  readonly accounts = new Set<string>();
  /** Bundles received, resends included. */
  readonly bundles: (readonly string[])[] = [];
  /** Why a bundle would fail as a whole. */
  bundleFailure: string | undefined;
  /** Replaces what the network says of one signature. */
  statusOf: ((signature: string) => SolanaStatus | undefined) | undefined;
  #hashes = 0;
  #landed = false;

  latestBlockhash(): Promise<RecentBlockhash> {
    this.#hashes += 1;
    // Base58 has no zero: count in digits 1 to 9.
    const suffix = this.#hashes.toString(9).replace(/\d/g, (digit) => String(Number(digit) + 1));
    return Promise.resolve({
      blockhash: (this.blockhash ??
        `SURFNETxSAFEHASH${"x".repeat(27 - suffix.length)}${suffix}`) as Blockhash,
      lastValidBlockHeight: this.height + 150n,
    });
  }

  simulate(
    _chainKey: string,
    _wire: string,
    _payer: string,
    replaceBlockhash: boolean,
  ): Promise<SolanaSimulation> {
    this.calls.push(replaceBlockhash ? "simulate" : "simulate-final");
    const next = this.simulations.length > 1 ? this.simulations.shift() : this.simulations[0];
    return Promise.resolve({ failure: undefined, units: 300n, changes: NOTHING, ...next });
  }

  priorityFees(): Promise<bigint[]> {
    return Promise.resolve(this.fees);
  }

  broadcast(_chainKey: string, wire: string): Promise<void> {
    this.calls.push("broadcast");
    const failure = this.failBroadcasts.shift();
    if (failure !== undefined) {
      return Promise.reject(failure);
    }
    this.sent.push(wire);
    this.#landed ||= this.land;
    return Promise.resolve();
  }

  simulateBundle(): Promise<string | undefined> {
    this.calls.push("simulate-bundle");
    return Promise.resolve(this.bundleFailure);
  }

  sendBundle(_chainKey: string, wires: readonly string[]): Promise<void> {
    this.calls.push("bundle");
    const failure = this.failBroadcasts.shift();
    if (failure !== undefined) {
      return Promise.reject(failure);
    }
    this.bundles.push(wires);
    this.#landed ||= this.land;
    return Promise.resolve();
  }

  status(_chainKey: string, signature: string): Promise<SolanaStatus | undefined> {
    if (this.statusOf !== undefined) {
      return Promise.resolve(this.statusOf(signature));
    }
    return Promise.resolve(
      this.#landed ? { commitment: "confirmed", failure: this.landedFailure } : undefined,
    );
  }

  accountExists(_chainKey: string, account: string): Promise<boolean> {
    return Promise.resolve(this.accounts.has(account));
  }

  finalizedHeight(): Promise<bigint> {
    return Promise.resolve(this.height);
  }

  changes(): Promise<WalletChanges | undefined> {
    return Promise.resolve(NOTHING);
  }
}
