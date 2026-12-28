import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BACKUP_CHECK_MS,
  CHECK_WORDS,
  Keystore,
  KeystoreError,
  VAULT_FILE,
  type BackupFlag,
  type KnownWallet,
} from "./keystore";
import { newEntropy, wordsOf } from "./mnemonic";
import { findSecrets, secretsOf } from "../security/secrets";
import { VaultDamagedError } from "./vault";

const PASSWORD = "a long enough password";

function memoryFlag(): BackupFlag {
  let verified = false;
  return {
    get: () => verified,
    set: (value) => {
      verified = value;
    },
  };
}

describe("keystore", () => {
  let dir: string;
  let keystore: Keystore;
  let locks: string[];
  let now: number;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hilo-keystore-"));
    locks = [];
    now = 0;
    keystore = new Keystore({
      dir,
      backupFlag: memoryFlag(),
      autoLockMs: 60_000,
      now: () => now,
      onLock: (reason) => locks.push(reason),
      encrypt: { testingCost: 2 ** 10 },
    });
  });

  afterEach(() => {
    keystore.lock();
    rmSync(dir, { recursive: true, force: true });
    vi.useRealTimers();
  });

  /** Creates the vault and answers the backup check. */
  async function createVerified(): Promise<string[]> {
    const words = await keystore.create(PASSWORD);
    const positions = keystore.status().backupCheck ?? [];
    keystore.verifyBackup(Object.fromEntries(positions.map((p) => [p, words[p - 1] ?? ""])));
    return words;
  }

  it("creates a 24-word vault, encrypted on disk", async () => {
    expect(keystore.status().state).toBe("none");
    const words = await keystore.create(PASSWORD);
    expect(words).toHaveLength(24);
    // Single words are no test: "name" is a BIP-39 word and a field of the file, and base64 can
    // spell short words. Runs of words, the entropy, the seed and keys are.
    const onDisk = readFileSync(join(dir, VAULT_FILE));
    expect(findSecrets(secretsOf(words, PASSWORD, 2), onDisk)).toEqual([]);
    expect(keystore.status()).toMatchObject({ state: "unlocked", backupVerified: false });
    await expect(keystore.create(PASSWORD)).rejects.toMatchObject({ code: "exists" });
  });

  it("refuses wallets until the backup is verified, and checks the words", async () => {
    const words = await keystore.create(PASSWORD);
    expect(() => keystore.wallets()).toThrow(/Verify your backup/);
    const positions = keystore.status().backupCheck ?? [];
    expect(positions).toHaveLength(CHECK_WORDS);
    const wrong = Object.fromEntries(positions.map((p) => [p, "abandon"]));
    expect(() => {
      keystore.verifyBackup({ ...wrong, [positions[0] ?? 1]: words[(positions[0] ?? 1) - 1] });
    }).toThrow(/do not match/);
    keystore.verifyBackup(
      Object.fromEntries(positions.map((p) => [p, ` ${(words[p - 1] ?? "").toUpperCase()} `])),
    );
    expect(keystore.status()).toMatchObject({ backupVerified: true, backupCheck: undefined });
    expect(keystore.wallets().address(0)).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(() => {
      keystore.verifyBackup({});
    }).toThrow(/Show the backup words first/);
  });

  it("only shows the words again for the right password, and only while unlocked", async () => {
    const words = await createVerified();
    await expect(keystore.revealBackup("not the password")).rejects.toMatchObject({
      code: "wrong-password",
    });
    expect(await keystore.revealBackup(PASSWORD)).toEqual(words);
    expect(keystore.status().backupCheck).toHaveLength(CHECK_WORDS);
    keystore.lock();
    await expect(keystore.revealBackup(PASSWORD)).rejects.toMatchObject({ code: "locked" });
    expect(keystore.status().state).toBe("locked");
  });

  it("drops an unanswered backup check after a while", async () => {
    await keystore.create(PASSWORD);
    expect(keystore.status().backupCheck).toHaveLength(CHECK_WORDS);
    now += BACKUP_CHECK_MS;
    expect(keystore.status().backupCheck).toBeUndefined();
    expect(() => {
      keystore.verifyBackup({});
    }).toThrow(/Show the backup words first/);
  });

  it("runs one password attempt at a time, so the throttle cannot be raced", async () => {
    await createVerified();
    keystore.lock();
    const attempts = await Promise.allSettled(
      Array.from({ length: 40 }, (_, i) => keystore.unlock(i === 0 ? "wrong password 0" : "x")),
    );
    const codes = attempts.map((attempt) =>
      attempt.status === "rejected" ? (attempt.reason as KeystoreError).code : "ok",
    );
    expect(codes[0]).toBe("wrong-password");
    expect(codes.slice(1).every((code) => code === "busy")).toBe(true);
  });

  it("creates one vault when asked twice at once", async () => {
    const results = await Promise.allSettled([
      keystore.create(PASSWORD),
      keystore.create(`${PASSWORD} 2`),
    ]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    keystore.lock();
    await keystore.unlock(PASSWORD);
    expect(keystore.status().state).toBe("unlocked");
  });

  it("never replaces a vault file, even when two runners race, and leaves no temporary files", async () => {
    // Separate instances share no lock: both pass the existence check, and the file system decides.
    const second = new Keystore({
      dir,
      backupFlag: memoryFlag(),
      encrypt: { testingCost: 2 ** 10 },
    });
    const results = await Promise.allSettled([
      keystore.create(PASSWORD),
      second.create(`${PASSWORD} 2`),
    ]);
    second.lock();
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "exists" },
    });
    expect(readdirSync(dir)).toEqual([VAULT_FILE]);
    const winner = results[0].status === "fulfilled" ? PASSWORD : `${PASSWORD} 2`;
    keystore.lock();
    await keystore.unlock(winner);
    expect(keystore.status().state).toBe("unlocked");
  });

  it("refuses a vault that does not derive the saved wallets, whichever way it is opened", async () => {
    const words = await createVerified();
    const saved = [{ index: 0, address: keystore.wallets().address(0), label: "Main" }];
    keystore.lock();
    // Another vault with the same password, in the same place.
    const otherDir = mkdtempSync(join(tmpdir(), "hilo-keystore-"));
    const other = new Keystore({
      dir: otherDir,
      backupFlag: memoryFlag(),
      encrypt: { testingCost: 2 ** 10 },
    });
    expect(await other.create(PASSWORD)).not.toEqual(words);
    other.lock();
    writeFileSync(join(dir, VAULT_FILE), readFileSync(join(otherDir, VAULT_FILE)));
    rmSync(otherDir, { recursive: true, force: true });

    const checked = new Keystore({
      dir,
      backupFlag: { get: () => true, set: () => undefined },
      knownWallets: () => saved,
      encrypt: { testingCost: 2 ** 10 },
    });
    await expect(checked.unlock(PASSWORD)).rejects.toMatchObject({
      code: "mismatch",
      message: expect.stringMatching(/Main differs/) as unknown,
    });
    expect(checked.status().state).toBe("locked");
    await expect(checked.revealBackup(PASSWORD)).rejects.toMatchObject({ code: "locked" });
    expect(() => checked.wallets()).toThrow(/locked/);
  });

  it("will not create a vault while wallets of a missing one are saved", async () => {
    const orphaned = new Keystore({
      dir,
      backupFlag: memoryFlag(),
      knownWallets: () => [{ index: 0, address: "0x0", label: "Main" }],
      encrypt: { testingCost: 2 ** 10 },
    });
    await expect(orphaned.create(PASSWORD)).rejects.toMatchObject({ code: "mismatch" });
    expect(orphaned.status().state).toBe("none");
  });

  it("locks, unlocks with the same wallets, and fails cleanly on a wrong password", async () => {
    await createVerified();
    const address = keystore.wallets().address(3);
    keystore.lock();
    expect(keystore.status().state).toBe("locked");
    expect(() => keystore.wallets()).toThrow(/locked/);
    const failure = await keystore.unlock("wrong password here").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(KeystoreError);
    expect((failure as KeystoreError).message).toBe("Wrong password.");
    expect(keystore.status().state).toBe("locked");
    await keystore.unlock(PASSWORD);
    expect(keystore.wallets().address(3)).toBe(address);
    expect(locks).toEqual(["manual"]);
  });

  it("stays locked when it is locked by hand while the password is checked", async () => {
    await createVerified();
    keystore.lock();
    const unlocking = keystore.unlock(PASSWORD);
    keystore.lock();
    await expect(unlocking).rejects.toMatchObject({ code: "locked" });
    expect(keystore.status().state).toBe("locked");
    await keystore.unlock(PASSWORD);
    expect(keystore.status().state).toBe("unlocked");
  });

  it("slows down repeated wrong passwords", async () => {
    await createVerified();
    keystore.lock();
    for (let i = 0; i < 5; i += 1) {
      await expect(keystore.unlock("wrong password here")).rejects.toMatchObject({
        code: "wrong-password",
      });
    }
    await expect(keystore.unlock(PASSWORD)).rejects.toMatchObject({ code: "throttled" });
    now += 30_001;
    await keystore.unlock(PASSWORD);
  });

  it("locks itself after inactivity, and activity postpones it", async () => {
    vi.useFakeTimers();
    await createVerified();
    vi.advanceTimersByTime(59_000);
    keystore.wallets(); // activity
    vi.advanceTimersByTime(59_000);
    expect(keystore.status().state).toBe("unlocked");
    vi.advanceTimersByTime(1_001);
    expect(keystore.status().state).toBe("locked");
    expect(locks).toEqual(["inactivity"]);
  });

  it("detects a damaged vault file", async () => {
    await createVerified();
    keystore.lock();
    const path = join(dir, VAULT_FILE);
    writeFileSync(path, readFileSync(path, "utf8").replace('"tag": "', '"tag": "AAAA'));
    await expect(keystore.unlock(PASSWORD)).rejects.toBeInstanceOf(VaultDamagedError);
  });

  it("rejects weak passwords, even long ones, and missing vaults", async () => {
    for (const weak of ["short", "password1234", "aaaaaaaaaaaa", "qwertyuiop123"]) {
      await expect(keystore.create(weak)).rejects.toMatchObject({ code: "weak-password" });
    }
    await expect(keystore.create("password1234")).rejects.toThrow(/too easy to guess/);
    expect(keystore.status().state).toBe("none");
    await expect(keystore.unlock(PASSWORD)).rejects.toMatchObject({ code: "missing" });
  });

  describe("restore from words", () => {
    /** A vault with one saved wallet, whose file is then lost. */
    async function loseVaultFile(): Promise<{ words: string[]; saved: KnownWallet[] }> {
      const words = await createVerified();
      const saved = [{ index: 0, address: keystore.wallets().address(0), label: "Main" }];
      keystore.lock();
      rmSync(join(dir, VAULT_FILE));
      return { words, saved };
    }

    function restorer(saved: readonly KnownWallet[]): Keystore {
      return new Keystore({
        dir,
        backupFlag: memoryFlag(),
        knownWallets: () => saved,
        encrypt: { testingCost: 2 ** 10 },
      });
    }

    it("rebuilds the vault with a new password when the words derive the saved wallets", async () => {
      const { words, saved } = await loseVaultFile();
      const restored = restorer(saved);
      // A new vault is refused while those wallets are saved.
      await expect(restored.create(PASSWORD)).rejects.toThrow(/restore the vault/);
      const newPassword = "violet canyon lamp 47 drift";
      await restored.restore(
        words.map((word) => ` ${word.toUpperCase()} `),
        newPassword,
      );
      expect(restored.status()).toMatchObject({ state: "unlocked", backupVerified: true });
      expect(restored.wallets().address(0)).toBe(saved[0]?.address);
      restored.lock();
      await expect(restored.unlock(PASSWORD)).rejects.toMatchObject({ code: "wrong-password" });
      await restored.unlock(newPassword);
      expect(restored.status().state).toBe("unlocked");
      restored.lock();
    });

    it("re-derives saved Solana wallets too, and refuses words that miss one", async () => {
      const words = await createVerified();
      const hd = keystore.wallets();
      const saved: KnownWallet[] = [
        { index: 0, address: hd.address(0), label: "Main" },
        { family: "solana", index: 0, address: hd.solana.address(0), label: "Main (Solana)" },
        { family: "solana", index: 1, address: hd.solana.address(1), label: "Second (Solana)" },
      ];
      keystore.lock();
      rmSync(join(dir, VAULT_FILE));
      const restored = restorer(saved);
      await restored.restore(words, PASSWORD);
      expect(restored.wallets().solana.address(1)).toBe(saved[2]?.address);
      restored.lock();
      rmSync(join(dir, VAULT_FILE));
      // The EVM wallet alone would match; a wrong Solana wallet is still caught.
      const tampered = restorer([
        saved[0]!,
        { family: "solana", index: 0, address: saved[2]?.address ?? "", label: "Main (Solana)" },
      ]);
      await expect(tampered.restore(words, PASSWORD)).rejects.toMatchObject({ code: "mismatch" });
    });

    it("refuses words that are invalid, or valid but someone else's", async () => {
      const { words, saved } = await loseVaultFile();
      const restored = restorer(saved);
      const swapped = [...words.slice(0, 22), words[23] ?? "", words[22] ?? ""];
      for (const bad of [words.slice(0, 23), [...words.slice(0, 23), "notaword"]]) {
        await expect(restored.restore(bad, PASSWORD)).rejects.toMatchObject({ code: "bad-words" });
      }
      // Two words swapped usually break the checksum; about 1 time in 256 they do not, and then
      // the wallet check catches them. Either way, refused.
      const failure = (await restored
        .restore(swapped, PASSWORD)
        .catch((error: unknown) => error)) as {
        code?: string;
      };
      expect(["bad-words", "mismatch"]).toContain(failure.code);
      const otherWords = wordsOf(newEntropy());
      await expect(restored.restore(otherWords, PASSWORD)).rejects.toMatchObject({
        code: "mismatch",
        message: "These words do not derive your saved wallets. Check each word and their order.",
      });
      expect(restored.status().state).toBe("none");
      expect(readdirSync(dir)).toEqual([]);
      await expect(restored.restore(words, "password1234")).rejects.toMatchObject({
        code: "weak-password",
      });
      expect(restored.status().state).toBe("none");
    });

    it("never replaces an existing vault", async () => {
      const words = await createVerified();
      await expect(keystore.restore(words, PASSWORD)).rejects.toMatchObject({ code: "exists" });
    });
  });

  it("re-checks the password without changing anything, throttled like unlock", async () => {
    await createVerified();
    await keystore.verifyPassword(PASSWORD);
    expect(keystore.status().state).toBe("unlocked");
    for (let i = 0; i < 5; i += 1) {
      await expect(keystore.verifyPassword("wrong password here")).rejects.toMatchObject({
        code: "wrong-password",
      });
    }
    await expect(keystore.verifyPassword(PASSWORD)).rejects.toMatchObject({ code: "throttled" });
  });

  it("can be destroyed", async () => {
    await createVerified();
    keystore.destroy();
    expect(keystore.status().state).toBe("none");
  });
});
