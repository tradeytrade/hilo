import { MAINNET_OFF } from "@hilo/chain";
import { VAULT_KINDS, vaultOfChain, type VaultKind } from "@hilo/graph";
import { KeystoreError, type Keystore } from "./keystore";

/**
 * The vaults of this runner (ADR-0028): the development one, always, and the mainnet one only while
 * mainnet is on. Each is a `Keystore` with its own file, words and password. Code that
 * signs asks for the vault of a network, never for "the" vault.
 */
export class Vaults {
  constructor(
    readonly development: Keystore,
    private readonly real: Keystore,
    private readonly mainnetIsOn: () => boolean,
  ) {
    if (development.kind !== "development" || real.kind !== "mainnet") {
      throw new Error("Each vault needs a keystore of its own kind.");
    }
  }

  /** Undefined while mainnet is off: its file is not even read then. */
  get mainnet(): Keystore | undefined {
    return this.mainnetIsOn() ? this.real : undefined;
  }

  find(kind: VaultKind): Keystore | undefined {
    return kind === "mainnet" ? this.mainnet : this.development;
  }

  of(kind: VaultKind): Keystore {
    const keystore = this.find(kind);
    if (keystore === undefined) {
      throw new KeystoreError("missing", MAINNET_OFF);
    }
    return keystore;
  }

  /** The vault whose wallets sign for a chain, by key or EVM chain ID. */
  forChain(idOrKey: number | string): Keystore {
    const kind = vaultOfChain(idOrKey);
    if (kind === undefined) {
      throw new KeystoreError("mismatch", `Hilo does not know the network "${String(idOrKey)}".`);
    }
    return this.of(kind);
  }

  /** The kinds in use: both, or development alone while mainnet is off. */
  kinds(): VaultKind[] {
    return VAULT_KINDS.filter((kind) => this.find(kind) !== undefined);
  }

  all(): Keystore[] {
    return this.kinds().map((kind) => this.of(kind));
  }

  /**
   * The vault whose password guards what belongs to the whole runner (resetting the kill switch,
   * ending other sessions): the mainnet one when it exists, since that is where real money is.
   */
  get guard(): Keystore {
    const { mainnet } = this;
    return mainnet !== undefined && mainnet.status().state !== "none" ? mainnet : this.development;
  }

  /** A lock by hand means "nothing signs now", in both vaults. */
  lock(): void {
    for (const keystore of this.all()) {
      keystore.lock();
    }
  }

  /**
   * Postpones the auto-lock on a request from the editor. The editor reads balances and states on
   * its own while it is open, so for the mainnet vault only requests that change something count.
   */
  touch(changes: boolean): void {
    this.development.touch();
    if (changes) {
      this.mainnet?.touch();
    }
  }
}
