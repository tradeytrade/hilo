import type { Address } from "viem";
import { KeyedQueue } from "./keyed-queue";

/**
 * One queue per wallet and chain (ADR-0013): the next nonce is
 * max(pending nonce from the RPC, highest nonce Hilo signed + 1), and the work that uses it
 * (sign, journal, broadcast) runs before the next caller gets one. So sends from one wallet never
 * share or skip a nonce, however many run at once.
 */
export class NonceManager {
  readonly #queue = new KeyedQueue();

  constructor(
    private readonly pendingNonce: (chainKey: string, address: Address) => Promise<number>,
    private readonly highestSigned: (address: Address, chainId: number) => number | undefined,
  ) {}

  /** Runs `use` with the next nonce, alone for this wallet and chain. */
  withNext<T>(
    chainKey: string,
    chainId: number,
    address: Address,
    use: (nonce: number) => Promise<T>,
  ): Promise<T> {
    return this.exclusive(chainId, address, async () => {
      const fromRpc = await this.pendingNonce(chainKey, address);
      const signed = this.highestSigned(address, chainId);
      return use(Math.max(fromRpc, signed === undefined ? 0 : signed + 1));
    });
  }

  /** Runs `use` alone for this wallet and chain (replacements keep their nonce). */
  exclusive<T>(chainId: number, address: Address, use: () => Promise<T>): Promise<T> {
    return this.#queue.run(`${String(chainId)}:${address.toLowerCase()}`, use);
  }
}
