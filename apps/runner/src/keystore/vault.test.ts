import { describe, expect, it } from "vitest";
import { newEntropy } from "./mnemonic";
import {
  SCRYPT,
  VaultDamagedError,
  WrongPasswordError,
  decryptVault,
  encryptVault,
  parseVault,
} from "./vault";

const PASSWORD = "correct horse battery staple";
const fast = { testingCost: 2 ** 10 };

describe("vault encryption", () => {
  it("round-trips with the production parameters", async () => {
    const entropy = newEntropy();
    const file = await encryptVault(entropy, PASSWORD);
    expect(file.kdf).toMatchObject({ name: "scrypt", N: SCRYPT.N, r: 8, p: 1 });
    expect(file.cipher.name).toBe("aes-256-gcm");
    const text = JSON.stringify(file);
    expect(await decryptVault(parseVault(text), PASSWORD)).toEqual(entropy);
  });

  it("uses a fresh salt and IV each time", async () => {
    const entropy = newEntropy();
    const [a, b] = await Promise.all([
      encryptVault(entropy, PASSWORD, fast),
      encryptVault(entropy, PASSWORD, fast),
    ]);
    expect(a.kdf.salt).not.toBe(b.kdf.salt);
    expect(a.cipher.iv).not.toBe(b.cipher.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it("fails cleanly with a wrong password", async () => {
    const file = await encryptVault(newEntropy(), PASSWORD, fast);
    await expect(decryptVault(file, "wrong password!!")).rejects.toBeInstanceOf(WrongPasswordError);
  });

  it("rejects short passwords", async () => {
    await expect(encryptVault(newEntropy(), "short", fast)).rejects.toThrow(/at least 12/);
  });

  it.each([
    ["not JSON", (text: string) => text.slice(0, 40)],
    ["a missing field", (text: string) => text.replace('"tag"', '"tug"')],
    ["a flipped ciphertext byte", (text: string) => flipBase64(text, "ciphertext")],
    ["a flipped tag byte", (text: string) => flipBase64(text, "tag")],
    ["a changed parameter", (text: string) => text.replace('"p":1', '"p":2')],
    ["a different kind", (text: string) => text.replace('"development"', '"mainnet"')],
  ])("detects %s as damage", async (_, damage) => {
    const file = await encryptVault(newEntropy(), PASSWORD, fast);
    expect(() => parseVault(damage(JSON.stringify(file)))).toThrow(VaultDamagedError);
  });

  it("refuses a tampered file even when its checksum was recomputed", async () => {
    const file = await encryptVault(newEntropy(), PASSWORD, fast);
    // An attacker can recompute the checksum, but not the GCM tag: the header is authenticated.
    const tampered = { ...file, kdf: { ...file.kdf, N: 2 ** 11 } };
    const { checksum: _unused, ...body } = tampered;
    const { createHash } = await import("node:crypto");
    const { format, version, kind, kdf, cipher, ciphertext, tag } = body;
    const checksum = createHash("sha256")
      .update(JSON.stringify({ format, version, kind, kdf, cipher, ciphertext, tag }))
      .digest("hex");
    const reparsed = parseVault(JSON.stringify({ ...tampered, checksum }));
    await expect(decryptVault(reparsed, PASSWORD)).rejects.toBeInstanceOf(WrongPasswordError);
  });
});

function flipBase64(text: string, field: "ciphertext" | "tag"): string {
  const file = JSON.parse(text) as Record<string, string>;
  const bytes = Buffer.from(file[field] ?? "", "base64");
  bytes[0] = (bytes[0] ?? 0) ^ 1;
  return JSON.stringify({ ...file, [field]: bytes.toString("base64") });
}
