import { vaultOfChain, type VaultKind } from "@hilo/graph";
import { KeystoreError, type Keystore } from "./keystore";

/**
 * The vaults of this runner (ADR-0028), for development and for mainnet. Each is a `Keystore` with
 * its own file, words and password. Code that signs asks for the vault of a network, never for "the" vault.
 */
export class Vaults {
  constructor(
    readonly development: Keystore,
    readonly mainnet: Keystore,
  ) {
    if (development.kind !== "development" || mainnet.kind !== "mainnet") {
      throw new Error("Each vault needs a keystore of its own kind.");
    }
  }

  of(kind: VaultKind): Keystore {
    return kind === "mainnet" ? this.mainnet : this.development;
  }

  /** The vault whose wallets sign for a chain, by key or EVM chain ID. */
  forChain(idOrKey: number | string): Keystore {
    const kind = vaultOfChain(idOrKey);
    if (kind === undefined) {
      throw new KeystoreError("mismatch", `Hilo does not know the network "${String(idOrKey)}".`);
    }
    return this.of(kind);
  }

  /**
   * The vault whose password guards what belongs to the whole runner (resetting the kill switch,
   * ending other sessions): the mainnet one when it exists, since that is where real money is.
   */
  get guard(): Keystore {
    return this.mainnet.status().state !== "none" ? this.mainnet : this.development;
  }

  /** A lock by hand means "nothing signs now", in both vaults. */
  lock(): void {
    this.development.lock();
    this.mainnet.lock();
  }

  /**
   * Postpones the auto-lock on a request from the editor. The editor reads balances and states on
   * its own while it is open, so for the mainnet vault only requests that change something count.
   */
  touch(changes: boolean): void {
    this.development.touch();
    if (changes) {
      this.mainnet.touch();
    }
  }
}
