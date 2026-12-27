import { secp256k1 } from "@noble/curves/secp256k1.js";
import { HARDENED_OFFSET, HDKey } from "@scure/bip32";
import { bytesToHex, getAddress, type Address } from "viem";
import { publicKeyToAddress } from "viem/accounts";
import { SolanaHdWallets } from "./solana-derivation";

/** BIP-44 path of the external chain of account 0 for Ethereum. Wallet i is `${ACCOUNT_PATH}/i`. */
export const ACCOUNT_PATH = "m/44'/60'/0'/0";

/** Largest index a non-hardened child may have (BIP-32). */
export const MAX_INDEX = 2 ** 31 - 1;

function assertIndex(index: number): void {
  if (!Number.isInteger(index) || index < 0 || index > MAX_INDEX) {
    throw new Error(`Wallet index must be a whole number from 0 to ${String(MAX_INDEX)}.`);
  }
}

/** The address of a secp256k1 public key, in checksummed form. */
export function addressOfPublicKey(publicKey: Uint8Array): Address {
  const uncompressed = secp256k1.Point.fromBytes(publicKey).toBytes(false);
  return getAddress(publicKeyToAddress(bytesToHex(uncompressed)));
}

/**
 * The HD wallets of one seed. Keeps only the account node, never the seed or the root key, and
 * never hands out a private key except to a callback that must not keep it.
 */
export class HdWallets {
  #account: HDKey | undefined;
  /** The Solana wallets of the same seed (ADR-0022). */
  readonly solana: SolanaHdWallets;

  constructor(seed: Uint8Array) {
    this.solana = new SolanaHdWallets(seed);
    // One level at a time, so every intermediate node (root, m/44', m/44'/60', m/44'/60'/0') can
    // be wiped; derive(path) would leave them behind.
    let node = HDKey.fromMasterSeed(seed);
    for (const index of [44 + HARDENED_OFFSET, 60 + HARDENED_OFFSET, HARDENED_OFFSET, 0]) {
      const child = node.deriveChild(index);
      node.wipePrivateData();
      node = child;
    }
    this.#account = node;
  }

  #node(): HDKey {
    if (this.#account === undefined) {
      throw new Error("The wallets are locked.");
    }
    return this.#account;
  }

  address(index: number): Address {
    assertIndex(index);
    const child = this.#node().deriveChild(index);
    const { publicKey } = child;
    child.wipePrivateData();
    if (publicKey === null) {
      throw new Error("Could not derive a public key.");
    }
    return addressOfPublicKey(publicKey);
  }

  /**
   * Gives the private key of a wallet to `use`, then wipes it. `use` must not keep or return it.
   * Signing (Milestone 5) is the only intended caller.
   */
  withPrivateKey<T>(index: number, use: (privateKey: Uint8Array) => T): T {
    assertIndex(index);
    const child = this.#node().deriveChild(index);
    // The getter returns a copy, so both the copy and the node are wiped.
    const key = child.privateKey;
    try {
      if (key === null) {
        throw new Error("Could not derive a private key.");
      }
      return use(key);
    } finally {
      key?.fill(0);
      child.wipePrivateData();
    }
  }

  /** Best effort: JavaScript cannot guarantee that no copy remains in memory. */
  wipe(): void {
    this.#account?.wipePrivateData();
    this.#account = undefined;
    this.solana.wipe();
  }

  /** The address of wallet `index` of a family. */
  addressOf(family: "evm" | "solana", index: number): string {
    return family === "solana" ? this.solana.address(index) : this.address(index);
  }
}
