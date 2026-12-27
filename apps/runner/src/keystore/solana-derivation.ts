import { ed25519 } from "@noble/curves/ed25519.js";
import { encodeBase58, type SolanaAddress } from "@hilo/graph";
import { HARDENED_OFFSET, HDKey } from "micro-key-producer/slip10.js";
import { MAX_INDEX } from "./derivation";

/** Zeroes a node's secrets. Best effort: the library's own HMAC buffers are not reachable. */
function wipe(node: HDKey): void {
  node.privateKey.fill(0);
  node.chainCode.fill(0);
}

/**
 * The Solana wallets of one seed, by SLIP-0010 ed25519 (ADR-0022). Every level is hardened, so the
 * wallet index cannot be derived from a kept account node as on EVM: this keeps `m/44'/501'` and
 * derives `i'/0'` for each use, wiping each intermediate node. The seed and root are never kept.
 */
export class SolanaHdWallets {
  #coin: HDKey | undefined;

  constructor(seed: Uint8Array) {
    let node = HDKey.fromMasterSeed(seed);
    for (const index of [44, 501]) {
      const child = node.deriveChild(index + HARDENED_OFFSET);
      wipe(node);
      node = child;
    }
    this.#coin = node;
  }

  /** Derives wallet `index`'s private key, hands it to `use`, then wipes every derived node. */
  #withKey<T>(index: number, use: (privateKey: Uint8Array) => T): T {
    if (!Number.isInteger(index) || index < 0 || index > MAX_INDEX) {
      throw new Error(`Wallet index must be a whole number from 0 to ${String(MAX_INDEX)}.`);
    }
    if (this.#coin === undefined) {
      throw new Error("The wallets are locked.");
    }
    const account = this.#coin.deriveChild(index + HARDENED_OFFSET);
    const wallet = account.deriveChild(HARDENED_OFFSET);
    wipe(account);
    try {
      return use(wallet.privateKey);
    } finally {
      wipe(wallet);
    }
  }

  /** The wallet's address: its ed25519 public key in base58. */
  address(index: number): SolanaAddress {
    return this.#withKey(index, (key) => encodeBase58(ed25519.getPublicKey(key)) as SolanaAddress);
  }

  /**
   * Gives the private key of a wallet to `use`, then wipes it. `use` must not keep or return it.
   * Signing is the only intended caller.
   */
  withPrivateKey<T>(index: number, use: (privateKey: Uint8Array) => T): T {
    return this.#withKey(index, use);
  }

  /** Best effort: JavaScript cannot guarantee that no copy remains in memory. */
  wipe(): void {
    if (this.#coin !== undefined) {
      wipe(this.#coin);
    }
    this.#coin = undefined;
  }
}
