import { randomBytes, randomInt } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  rmSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import type { Address, Hex } from "viem";
import { isSafeBlockhash, solanaRpcConfig } from "@hilo/chain";
import {
  encodeBase58,
  vaultOfChain,
  type SolanaAddress,
  type SolanaChainKey,
  type VaultKind,
} from "@hilo/graph";
import { address, getBase64EncodedWireTransaction, type Transaction } from "@solana/kit";
import {
  consumeAuthorization,
  consumeSolanaAuthorization,
  type Authorization,
} from "../tx/authorization";
import { assertKnownNetwork } from "../tx/known-network";
import { inspectMessage, solanaApprovalDigest } from "../tx/solana-message";
import { HdWallets } from "./derivation";
import { ed25519PublicKey, ed25519SignWithKey } from "./sign-solana";
import { signWithKey, type UnsignedTransaction } from "./sign-transaction";
import { WORD_COUNT, entropyOfWords, newEntropy, seedOf, wordsOf } from "./mnemonic";
import { judgePassword } from "./password-strength";
import {
  WrongPasswordError,
  WrongVaultKindError,
  decryptVault,
  encryptVault,
  parseVault,
  type EncryptOptions,
  type VaultFile,
} from "./vault";

export const VAULT_FILES: Readonly<Record<VaultKind, string>> = {
  development: "keystore.dev.json",
  mainnet: "keystore.main.json",
};
export const VAULT_FILE = VAULT_FILES.development;
export const DEFAULT_AUTO_LOCK_MS = 15 * 60_000;
/** The mainnet vault locks sooner (ADR-0028 §B1). */
export const MAINNET_AUTO_LOCK_MS = 5 * 60_000;
/** Positions the user must type back to prove the backup. */
export const CHECK_WORDS = 3;
const FREE_ATTEMPTS = 5;
const BASE_PENALTY_MS = 30_000;
/** A backup check left unanswered this long is dropped; showing the words again starts a new one. */
export const BACKUP_CHECK_MS = 10 * 60_000;

export type KeystoreState = "none" | "locked" | "unlocked";

export interface KeystoreStatus {
  readonly state: KeystoreState;
  readonly kind: VaultKind;
  /** False until the user has typed back the requested words. */
  readonly backupVerified: boolean;
  /** 1-based positions of the words to type back, while a backup is being checked. */
  readonly backupCheck: readonly number[] | undefined;
  readonly autoLockMinutes: number;
}

/** Remembers whether the backup was verified. Not secret, so it lives in the database. */
export interface BackupFlag {
  get: () => boolean;
  set: (verified: boolean) => void;
}

export class KeystoreError extends Error {
  constructor(
    readonly code:
      | "exists"
      | "missing"
      | "locked"
      | "weak-password"
      | "wrong-password"
      | "same-password"
      | "other-seed"
      | "throttled"
      | "backup-required"
      | "backup-wrong"
      | "no-backup-check"
      | "busy"
      | "mismatch"
      | "bad-words",
    message: string,
  ) {
    super(message);
    this.name = "KeystoreError";
  }
}

export interface KeystoreOptions {
  readonly dir: string;
  /** Which seed it holds. Development unless said otherwise. */
  readonly kind?: VaultKind;
  readonly backupFlag: BackupFlag;
  readonly autoLockMs?: number;
  readonly now?: () => number;
  /** Called after locking, e.g. to tell connected editors. */
  readonly onLock?: (reason: "manual" | "inactivity") => void;
  readonly encrypt?: EncryptOptions;
  /**
   * The wallets saved so far (public data). Every opened vault must derive the same addresses, so
   * a swapped or foreign vault file is never used.
   */
  readonly knownWallets?: () => readonly KnownWallet[];
  /**
   * The saved wallets of the other vault. A vault that derives one of them holds the same seed, so
   * it is refused: development and mainnet never share their words (ADR-0028).
   */
  readonly otherWallets?: () => readonly KnownWallet[];
  /** Whether a password opens the other vault: the two must differ (ADR-0028). */
  readonly opensOther?: (password: string) => Promise<boolean>;
  /** Where the keys of new Solana accounts come from. Only tests replace it. */
  readonly accountKey?: () => Uint8Array;
}

export interface KnownWallet {
  /** Absent means EVM (wallets saved before Solana). */
  readonly family?: "evm" | "solana";
  readonly index: number;
  readonly address: string;
  readonly label: string;
}

/** Only the words to check, never the entropy: the root secret is not kept for this. */
interface PendingBackup {
  readonly expected: ReadonlyMap<number, string>;
  readonly expiresAt: number;
}

/** Makes a rename or link durable. Directories cannot be opened for syncing on Windows. */
function syncDirectory(dir: string): void {
  if (process.platform === "win32") {
    return;
  }
  const fd = openSync(dir, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** New passwords (create, restore) must be long and hard to guess. */
function assertStrong(password: string): void {
  const verdict = judgePassword(password);
  if (!verdict.ok) {
    throw new KeystoreError("weak-password", verdict.problem);
  }
}

/** Whether these wallets include one of `others`: the same seed. */
function sharedWith(wallets: HdWallets, others: readonly KnownWallet[]): boolean {
  return others.some(
    ({ family, index, address: known }) => wallets.addressOf(family ?? "evm", index) === known,
  );
}

function pickPositions(): number[] {
  const positions = new Set<number>();
  while (positions.size < CHECK_WORDS) {
    positions.add(randomInt(1, WORD_COUNT + 1));
  }
  return [...positions].sort((a, b) => a - b);
}

/** A wallet that a grant signs for. */
export type GrantWallet =
  | { readonly family: "evm"; readonly index: number; readonly address: Address }
  | { readonly family: "solana"; readonly index: number; readonly address: SolanaAddress };

type HeldKey = GrantWallet & { readonly key: Uint8Array };

/** The held key of exactly this wallet: a grant never signs for another one. */
function heldFor(
  held: readonly HeldKey[],
  family: GrantWallet["family"],
  index: number,
  from: string,
): Uint8Array {
  const own = held.find(
    (each) => each.family === family && each.index === index && each.address === from,
  );
  if (own === undefined) {
    throw new KeystoreError("mismatch", "Refusing to sign: the grant is for another wallet.");
  }
  return own.key;
}

/**
 * One seed, development or mainnet: created once, encrypted at rest, unlocked per session, and
 * locked after inactivity. The only place in Hilo that ever holds seed material. It signs only for
 * the networks of its own kind.
 */
export class Keystore {
  readonly #options: Required<Omit<KeystoreOptions, "onLock" | "encrypt">> &
    Pick<KeystoreOptions, "onLock" | "encrypt">;
  readonly kind: VaultKind;
  /** One slow vault operation (create, unlock, reveal) at a time; see #exclusive. */
  #busy = false;
  #wallets: HdWallets | undefined;
  #pending: PendingBackup | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #failures = 0;
  /** Counts locks by hand: one during a password check wins, and nothing is opened or held. */
  #manualLocks = 0;
  #blockedUntil = 0;
  /** Keys of accounts being created, until their one signature (ADR-0023 §3). Memory only. */
  readonly #newAccounts = new Map<string, Uint8Array>();
  /**
   * Keys held for schedule grants (ADR-0019), in memory only, kept while the vault itself
   * auto-locks. A manual lock, `releaseGrant` and a restart wipe them.
   */
  readonly #grantKeys = new Map<string, readonly HeldKey[]>();

  constructor(options: KeystoreOptions) {
    this.kind = options.kind ?? "development";
    this.#options = {
      kind: this.kind,
      autoLockMs: this.kind === "mainnet" ? MAINNET_AUTO_LOCK_MS : DEFAULT_AUTO_LOCK_MS,
      now: Date.now,
      knownWallets: () => [],
      otherWallets: () => [],
      opensOther: () => Promise.resolve(false),
      accountKey: () => crypto.getRandomValues(new Uint8Array(32)),
      ...options,
    };
  }

  get #file(): string {
    return VAULT_FILES[this.kind];
  }

  get #path(): string {
    return join(this.#options.dir, this.#file);
  }

  status(): KeystoreStatus {
    const state: KeystoreState = !existsSync(this.#path)
      ? "none"
      : this.#wallets === undefined
        ? "locked"
        : "unlocked";
    return {
      state,
      kind: this.kind,
      backupVerified: state !== "none" && this.#options.backupFlag.get(),
      backupCheck: this.#pendingCheck()?.positions,
      autoLockMinutes: Math.round(this.#options.autoLockMs / 60_000),
    };
  }

  /** Creates the vault and returns its words, once, for the user to write down. */
  create(password: string): Promise<string[]> {
    return this.#exclusive(async () => {
      if (existsSync(this.#path)) {
        throw new KeystoreError("exists", "A vault already exists. Unlock it instead.");
      }
      if (this.#options.knownWallets().length > 0) {
        throw new KeystoreError(
          "mismatch",
          `Saved wallets belong to a vault that is missing. Put its ${this.#file} back in the data folder, or restore the vault from its 24 words.`,
        );
      }
      await this.#assertNewPassword(password);
      const entropy = newEntropy();
      try {
        await this.#save(entropy, password);
        this.#options.backupFlag.set(false);
        this.#open(entropy);
        return this.#startBackup(entropy);
      } finally {
        entropy.fill(0);
      }
    });
  }

  /**
   * Rebuilds a lost vault file from its 24 words and a new password. The words must derive every
   * saved wallet, so a typo or someone else's words can never stand in for this vault. Typing all
   * 24 words proves the backup, so no check follows.
   */
  restore(words: readonly string[], password: string): Promise<void> {
    return this.#exclusive(async () => {
      if (existsSync(this.#path)) {
        throw new KeystoreError("exists", "A vault already exists. Unlock it instead.");
      }
      const entropy = entropyOfWords(words.map((word) => word.trim().toLowerCase()));
      if (entropy === undefined) {
        throw new KeystoreError(
          "bad-words",
          "These are not 24 valid recovery words. Check each word and their order.",
        );
      }
      try {
        await this.#assertNewPassword(password);
        try {
          this.#open(entropy);
        } catch (error) {
          if (error instanceof KeystoreError && error.code === "mismatch") {
            throw new KeystoreError(
              "mismatch",
              "These words do not derive your saved wallets. Check each word and their order.",
            );
          }
          throw error;
        }
        try {
          await this.#save(entropy, password);
        } catch (error) {
          this.lock();
          throw error;
        }
        this.#options.backupFlag.set(true);
        this.#clearPending();
      } finally {
        entropy.fill(0);
      }
    });
  }

  /**
   * Checks the password without changing anything: the step-up that a token alone cannot pass
   * (mainnet and above-limit confirmations, ADR-0019). Same throttle as unlock.
   */
  verifyPassword(password: string): Promise<void> {
    return this.#exclusive(async () => {
      const entropy = await this.#decrypt(password);
      entropy.fill(0);
    });
  }

  /**
   * Whether a password opens this vault, for the other vault to refuse it as its own. Not counted
   * as an attempt, and no way to guess: it is asked only while the other vault is being created,
   * and a wrong guess creates it, so there is never a second one.
   */
  async opensWith(password: string): Promise<boolean> {
    if (!existsSync(this.#path)) {
      return false;
    }
    const file = this.#parse();
    try {
      (await decryptVault(file, password)).fill(0);
      return true;
    } catch (error) {
      if (error instanceof WrongPasswordError) {
        return false;
      }
      throw error;
    }
  }

  /** Unlocks with the password. Repeated failures are slowed down. */
  unlock(password: string): Promise<void> {
    return this.#exclusive(async () => {
      const locks = this.#manualLocks;
      const entropy = await this.#decrypt(password);
      try {
        this.#assertNotLockedSince(locks);
        this.#open(entropy);
      } finally {
        entropy.fill(0);
      }
    });
  }

  /**
   * Shows the words again, only to someone who knows the password, and only while unlocked (so
   * every way of opening the vault goes through unlock and its checks). Starts a new check.
   */
  revealBackup(password: string): Promise<string[]> {
    return this.#exclusive(async () => {
      if (this.#wallets === undefined) {
        throw new KeystoreError("locked", "Unlock the vault first.");
      }
      const entropy = await this.#decrypt(password);
      try {
        return this.#startBackup(entropy);
      } finally {
        entropy.fill(0);
      }
    });
  }

  /** Checks the words typed back. `answers` maps 1-based positions to words. */
  verifyBackup(answers: Readonly<Record<number, string>>): void {
    const pending = this.#pendingCheck();
    if (pending === undefined) {
      throw new KeystoreError("no-backup-check", "Show the backup words first.");
    }
    const correct = [...pending.expected].every(
      ([position, word]) => answers[position]?.trim().toLowerCase() === word,
    );
    if (!correct) {
      throw new KeystoreError(
        "backup-wrong",
        "Some words do not match. Check your written backup and try again.",
      );
    }
    this.#options.backupFlag.set(true);
    this.#clearPending();
    this.touch();
  }

  lock(reason: "manual" | "inactivity" = "manual"): void {
    if (reason === "manual") {
      // A manual lock means "nothing signs now", grants included (ADR-0019).
      this.#manualLocks += 1;
      this.releaseAllGrants();
    }
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#clearPending();
    for (const account of [...this.#newAccounts.keys()]) {
      this.dropNewAccount(account as SolanaAddress);
    }
    const wasOpen = this.#wallets !== undefined;
    this.#wallets?.wipe();
    this.#wallets = undefined;
    // A manual lock also ends grants, which may exist while the vault itself is already locked.
    if (wasOpen || reason === "manual") {
      this.#options.onLock?.(reason);
    }
  }

  /**
   * Removes the vault: locks it (ending every grant), then deletes its file. Only for
   * the vault reset, after the password was checked and every saved wallet removed: the next vault
   * is a new seed with new words, and nothing can bring this one back but its own 24 words.
   */
  erase(): void {
    if (this.kind !== "development") {
      throw new KeystoreError("mismatch", "Only the development vault can be reset.");
    }
    // The file first: the lock that follows tells every editor there is no vault, not "locked".
    rmSync(this.#path, { force: true });
    this.#options.backupFlag.set(false);
    this.lock("manual");
  }

  /** The wallets, for an unlocked vault whose backup was verified. Counts as activity. */
  wallets(): HdWallets {
    if (this.#wallets === undefined) {
      throw new KeystoreError("locked", "The vault is locked. Unlock it with your password.");
    }
    if (!this.#options.backupFlag.get()) {
      throw new KeystoreError(
        "backup-required",
        "Verify your backup words before using the wallets.",
      );
    }
    this.touch();
    return this.#wallets;
  }

  /**
   * Signs one transaction of wallet `index`. The only way to a signature: it needs an
   * authorization the user granted for exactly these fields, and uses it up (ADR-0019).
   */
  signTransaction(
    index: number,
    from: Address,
    authorization: Authorization,
    transaction: UnsignedTransaction,
  ): Hex {
    this.#assertMaySignFor(transaction.chainId);
    const { grantId } = authorization;
    const granted = grantId !== undefined;
    const held = granted ? this.#grantKeys.get(grantId) : undefined;
    if (granted && held === undefined) {
      throw new KeystoreError("locked", "Refusing to sign: the grant or rule has ended.");
    }
    const wallets = granted ? undefined : this.wallets();
    // Only what the approved digest covers may be signed: no contract creation (no `to`), no
    // other transaction type, and no access list.
    if (
      transaction.to === undefined ||
      transaction.to === null ||
      transaction.type !== "eip1559" ||
      (transaction.accessList !== undefined && transaction.accessList.length > 0)
    ) {
      throw new KeystoreError(
        "mismatch",
        "Refusing to sign: Hilo signs plain EIP-1559 transactions to an address only.",
      );
    }
    consumeAuthorization(
      authorization,
      {
        chainId: transaction.chainId,
        from,
        to: transaction.to,
        value: transaction.value ?? 0n,
        data: transaction.data ?? "0x",
        gas: transaction.gas ?? 0n,
        maxFeePerGas: transaction.maxFeePerGas ?? 0n,
        maxPriorityFeePerGas: transaction.maxPriorityFeePerGas ?? 0n,
      },
      transaction.nonce,
    );
    if (held !== undefined) {
      return signWithKey(heldFor(held, "evm", index, from), transaction);
    }
    if (wallets?.address(index) !== from) {
      throw new KeystoreError("mismatch", "This wallet does not belong to the open vault.");
    }
    return wallets.withPrivateKey(index, (key) => signWithKey(key, transaction));
  }

  /**
   * A fresh key for an account about to be created, such as a new token. Returns its address. The
   * key stays in memory, signs the one transaction that creates the account, and is wiped then, or
   * by `dropNewAccount`, or when the vault locks. Nothing can read it.
   */
  newAccount(): SolanaAddress {
    this.wallets(); // only for an open vault: nothing else could sign the transaction
    const key = this.#options.accountKey();
    const account = encodeBase58(ed25519PublicKey(key)) as SolanaAddress;
    this.#newAccounts.set(account, key);
    return account;
  }

  /** Wipes the key of an account that was not created after all. Harmless if already used. */
  dropNewAccount(account: SolanaAddress): void {
    this.#newAccounts.get(account)?.fill(0);
    this.#newAccounts.delete(account);
  }

  /**
   * Signs a compiled Solana message (ADR-0022 §4) for Solana wallet `index`. Refuses unless the
   * message is a version 0 message that only `from` signs and pays for, its blockhash is allowed
   * on the network (never a real one on the fork), and `authorization` covers exactly it, apart
   * from the blockhash. With `newAccount`, that account signs too, once, and only if the message
   * creates it. Returns the wire transaction (base64) and its signature (base58).
   */
  signSolanaTransaction(
    index: number,
    from: SolanaAddress,
    chainKey: SolanaChainKey,
    authorization: Authorization,
    messageBytes: Uint8Array,
    newAccount?: SolanaAddress,
  ): { readonly wire: string; readonly signature: string } {
    this.#assertMaySignFor(chainKey);
    const { grantId } = authorization;
    const granted = grantId !== undefined;
    const held = granted ? this.#grantKeys.get(grantId) : undefined;
    if (granted && held === undefined) {
      throw new KeystoreError("locked", "Refusing to sign: the grant or rule has ended.");
    }
    const wallets = granted ? undefined : this.wallets();
    const message = inspectMessage(messageBytes);
    const signers = newAccount === undefined ? [from] : [from, newAccount];
    if (message.signers.join() !== signers.join()) {
      throw new KeystoreError(
        "mismatch",
        "Refusing to sign: Hilo signs Solana transactions its wallet alone signs and pays for.",
      );
    }
    const accountKey = newAccount && this.#newAccounts.get(newAccount);
    if (newAccount !== undefined) {
      if (authorization.level !== "granted" && accountKey === undefined) {
        throw new KeystoreError(
          "locked",
          "Refusing to sign: the new account's key is gone. It works once, and locking the vault wipes it. Run this again.",
        );
      }
      if (authorization.level === "granted" || !message.created.includes(address(newAccount))) {
        throw new KeystoreError(
          "mismatch",
          "Refusing to sign: a new account signs only the transaction that creates it, approved by you.",
        );
      }
    }
    const network = solanaRpcConfig(chainKey);
    if (network === undefined || !isSafeBlockhash(network, message.blockhash)) {
      throw new KeystoreError(
        "mismatch",
        network?.identity.kind === "surfpool"
          ? "Refusing to sign: this blockhash is not from the local fork, so the transaction could be replayed on a real network."
          : "Refusing to sign: this blockhash is from a local fork, not from the network the transaction is for.",
      );
    }
    consumeSolanaAuthorization(authorization, solanaApprovalDigest(chainKey, messageBytes));
    let signature: Uint8Array;
    if (held !== undefined) {
      signature = ed25519SignWithKey(heldFor(held, "solana", index, from), messageBytes);
    } else {
      if (wallets?.solana.address(index) !== from) {
        throw new KeystoreError("mismatch", "This wallet does not belong to the open vault.");
      }
      signature = wallets.solana.withPrivateKey(index, (key) =>
        ed25519SignWithKey(key, messageBytes),
      );
    }
    const signatures: Record<string, Uint8Array> = { [from]: signature };
    if (newAccount !== undefined && accountKey !== undefined) {
      signatures[newAccount] = ed25519SignWithKey(accountKey, messageBytes);
      this.dropNewAccount(newAccount);
    }
    const transaction = { messageBytes, signatures } as unknown as Transaction;
    return {
      wire: getBase64EncodedWireTransaction(transaction),
      signature: encodeBase58(signature),
    };
  }

  /**
   * Checks the password once, then derives the wallets of each grant and keeps their keys until it
   * is released. All of them or none. Needs a verified backup, like every use of the wallets. The
   * vault itself does not stay unlocked.
   */
  holdForGrants(
    grants: readonly { readonly id: string; readonly wallets: readonly GrantWallet[] }[],
    password: string,
  ): Promise<void> {
    return this.#exclusive(async () => {
      if (!this.#options.backupFlag.get()) {
        throw new KeystoreError(
          "backup-required",
          "Verify your backup words before using the wallets.",
        );
      }
      const locks = this.#manualLocks;
      const entropy = await this.#decrypt(password);
      const seed = this.#derive(entropy);
      entropy.fill(0);
      try {
        this.#assertNotLockedSince(locks);
        for (const { index, family, address } of grants.flatMap(({ wallets }) => wallets)) {
          if ((family === "solana" ? seed.solana : seed).address(index) !== address) {
            throw new KeystoreError("mismatch", "This wallet does not belong to the vault.");
          }
        }
        for (const { id, wallets } of grants) {
          this.releaseGrant(id);
          this.#grantKeys.set(
            id,
            wallets.map((wallet) => ({
              ...wallet,
              // A copy that outlives the callback, on purpose: this is the key the grant holds.
              key: (wallet.family === "solana" ? seed.solana : seed).withPrivateKey(
                wallet.index,
                (privateKey) => Uint8Array.from(privateKey),
              ),
            })),
          );
        }
      } finally {
        seed.wipe();
      }
    });
  }

  #assertNotLockedSince(locks: number): void {
    if (locks !== this.#manualLocks) {
      throw new KeystoreError("locked", "The vault was locked meanwhile. Try again.");
    }
  }

  /** Wipes the keys of one grant. */
  releaseGrant(grantId: string): void {
    for (const { key } of this.#grantKeys.get(grantId) ?? []) {
      key.fill(0);
    }
    this.#grantKeys.delete(grantId);
  }

  /** Wipes one wallet's key wherever it is held: the wallet left Hilo. */
  releaseWallet(wallet: string): void {
    for (const [id, held] of this.#grantKeys) {
      for (const { key } of held.filter(({ address }) => address === wallet)) {
        key.fill(0);
      }
      this.#grantKeys.set(
        id,
        held.filter(({ address }) => address !== wallet),
      );
    }
  }

  releaseAllGrants(): void {
    for (const id of [...this.#grantKeys.keys()]) {
      this.releaseGrant(id);
    }
  }

  /** Whether a grant's keys are held (for status and tests). */
  holdsGrant(grantId: string, wallet?: string): boolean {
    const held = this.#grantKeys.get(grantId);
    return wallet === undefined
      ? held !== undefined
      : held?.some(({ address }) => address === wallet) === true;
  }

  /** Postpones the auto-lock. Called on every authenticated request. */
  touch(): void {
    if (this.#wallets === undefined) {
      return;
    }
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      this.lock("inactivity");
    }, this.#options.autoLockMs);
    this.#timer.unref();
  }

  /** Deletes the vault. Only used by tests and by a future, confirmed reset flow. */
  destroy(): void {
    this.lock();
    rmSync(this.#path, { force: true });
  }

  /**
   * Runs one slow vault operation at a time. Others are refused at once, so concurrent requests
   * can neither race the password throttle nor create two vaults.
   */
  async #exclusive<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#busy) {
      throw new KeystoreError("busy", "The vault is busy with another request. Try again.");
    }
    this.#busy = true;
    try {
      return await operation();
    } finally {
      this.#busy = false;
    }
  }

  /**
   * Writes a new vault file without ever replacing one: a unique temporary file, flushed to disk,
   * then hard-linked to the final name, which fails if that name already exists.
   */
  #writeNew(content: string): void {
    const temporary = `${this.#path}.${randomBytes(6).toString("hex")}.tmp`;
    const fd = openSync(temporary, "wx", 0o600);
    try {
      writeSync(fd, content);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      linkSync(temporary, this.#path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") {
        throw new KeystoreError("exists", "A vault already exists. Unlock it instead.");
      }
      throw error;
    } finally {
      rmSync(temporary, { force: true });
    }
    syncDirectory(this.#options.dir);
  }

  /**
   * Refuses a signature for a network of the other vault. The pipeline checks it too; this check
   * does not rely on it.
   */
  #assertMaySignFor(idOrKey: number | string): void {
    if (vaultOfChain(idOrKey) !== this.kind) {
      throw new KeystoreError(
        "mismatch",
        `Refusing to sign: the ${this.kind} vault does not sign for this network.`,
      );
    }
    assertKnownNetwork(idOrKey);
  }

  /** A new password must be strong, and not the other vault's: one leak never opens both. */
  async #assertNewPassword(password: string): Promise<void> {
    assertStrong(password);
    if (await this.#options.opensOther(password)) {
      const other: VaultKind = this.kind === "mainnet" ? "development" : "mainnet";
      throw new KeystoreError(
        "same-password",
        `This password opens your ${other} vault. Choose a different one, so that a single leaked password can never open both.`,
      );
    }
  }

  async #save(entropy: Uint8Array, password: string): Promise<void> {
    const file = await encryptVault(entropy, password, {
      ...this.#options.encrypt,
      kind: this.kind,
    });
    this.#writeNew(`${JSON.stringify(file, null, 2)}\n`);
  }

  /** The vault file, which must hold this kind of vault. */
  #parse(): VaultFile {
    try {
      return parseVault(readFileSync(this.#path, "utf8"), this.kind);
    } catch (error) {
      if (error instanceof WrongVaultKindError) {
        throw new KeystoreError("mismatch", error.message);
      }
      throw error;
    }
  }

  #derive(entropy: Uint8Array): HdWallets {
    const seed = seedOf(entropy);
    const wallets = new HdWallets(seed);
    seed.fill(0);
    return wallets;
  }

  /** Opens the wallets, after checking they are the ones saved so far, and not the other vault's. */
  #open(entropy: Uint8Array): void {
    const wallets = this.#derive(entropy);
    if (sharedWith(wallets, this.#options.otherWallets())) {
      wallets.wipe();
      this.lock();
      throw new KeystoreError(
        "other-seed",
        "These are the words of your other vault. Development and mainnet never share a seed, so use this vault's own words.",
      );
    }
    const mismatch = this.#options
      .knownWallets()
      .find((wallet) => wallets.addressOf(wallet.family ?? "evm", wallet.index) !== wallet.address);
    if (mismatch !== undefined) {
      wallets.wipe();
      this.lock();
      throw new KeystoreError(
        "mismatch",
        `This vault does not match the saved wallets (${mismatch.label} differs). Put the right ${this.#file} back in the data folder.`,
      );
    }
    this.#wallets?.wipe();
    this.#wallets = wallets;
    this.touch();
  }

  #startBackup(entropy: Uint8Array): string[] {
    const words = wordsOf(entropy);
    this.#pending = {
      expected: new Map(pickPositions().map((position) => [position, words[position - 1] ?? ""])),
      expiresAt: this.#options.now() + BACKUP_CHECK_MS,
    };
    return words;
  }

  #pendingCheck(): { positions: number[]; expected: ReadonlyMap<number, string> } | undefined {
    const pending = this.#pending;
    if (pending === undefined || this.#options.now() >= pending.expiresAt) {
      this.#pending = undefined;
      return undefined;
    }
    return { positions: [...pending.expected.keys()], expected: pending.expected };
  }

  #clearPending(): void {
    this.#pending = undefined;
  }

  async #decrypt(password: string): Promise<Uint8Array> {
    if (!existsSync(this.#path)) {
      throw new KeystoreError("missing", "There is no vault yet. Create one first.");
    }
    const wait = this.#blockedUntil - this.#options.now();
    if (wait > 0) {
      throw new KeystoreError(
        "throttled",
        `Too many wrong passwords. Try again in ${String(Math.ceil(wait / 1000))} s.`,
      );
    }
    const file = this.#parse();
    try {
      const entropy = await decryptVault(file, password);
      this.#failures = 0;
      return entropy;
    } catch (error) {
      if (error instanceof WrongPasswordError) {
        this.#failures += 1;
        const over = this.#failures - FREE_ATTEMPTS;
        if (over >= 0) {
          this.#blockedUntil = this.#options.now() + BASE_PENALTY_MS * 2 ** Math.min(over, 6);
        }
        throw new KeystoreError("wrong-password", "Wrong password.");
      }
      throw error;
    }
  }
}
