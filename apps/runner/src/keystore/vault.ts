import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from "node:crypto";
import { VAULT_KINDS, type VaultKind } from "@hilo/graph";
import { z } from "zod";
import { MIN_PASSWORD_LENGTH } from "./password-strength";

/**
 * Key derivation: scrypt N=2^17, r=8, p=1 (128 MiB, about 0.3–1 s). Above the OWASP minimum
 * (N=2^17, r=8, p=1) for scrypt.
 */
export const SCRYPT = { N: 2 ** 17, r: 8, p: 1, keyLength: 32 } as const;
const SALT_BYTES = 32;
const IV_BYTES = 12; // 96 bits, the size AES-GCM is designed for
const TAG_BYTES = 16;

export { MIN_PASSWORD_LENGTH };

const base64 = z.string().regex(/^[A-Za-z0-9+/]+=*$/);

const VaultHeaderSchema = z.object({
  format: z.literal("hilo-vault"),
  version: z.literal(1),
  /** Authenticated with the rest of the header, so one kind of vault can't pose as the other. */
  kind: z.enum(VAULT_KINDS),
  kdf: z.object({
    name: z.literal("scrypt"),
    N: z
      .number()
      .int()
      .min(2 ** 10),
    r: z.number().int().min(1),
    p: z.number().int().min(1),
    salt: base64,
  }),
  cipher: z.object({ name: z.literal("aes-256-gcm"), iv: base64 }),
});

const VaultFileSchema = VaultHeaderSchema.extend({
  ciphertext: base64,
  tag: base64,
  /** SHA-256 of everything above. Not a security control: it tells damage apart from a wrong password. */
  checksum: z.string().regex(/^[0-9a-f]{64}$/),
});

export type VaultFile = z.infer<typeof VaultFileSchema>;

export class VaultDamagedError extends Error {
  constructor(detail: string) {
    super(`The vault file is damaged (${detail}). Restore it from a backup of the data folder.`);
    this.name = "VaultDamagedError";
  }
}

/** An intact vault file, but of the other seed (ADR-0028): renamed or copied by mistake. */
export class WrongVaultKindError extends Error {
  constructor(expected: VaultKind, found: VaultKind) {
    super(
      `This file holds the ${found} vault, not the ${expected} one. Put the right file back in the data folder.`,
    );
    this.name = "WrongVaultKindError";
  }
}

export class WrongPasswordError extends Error {
  constructor() {
    super("Wrong password.");
    this.name = "WrongPasswordError";
  }
}

function header(file: VaultFile): z.infer<typeof VaultHeaderSchema> {
  const { format, version, kind, kdf, cipher } = file;
  return { format, version, kind, kdf, cipher };
}

/** The exact bytes that authenticate the header (AES-GCM additional data). */
function additionalData(file: z.infer<typeof VaultHeaderSchema>): Buffer {
  return Buffer.from(JSON.stringify(header(file as VaultFile)), "utf8");
}

function checksumOf(file: Omit<VaultFile, "checksum">): string {
  const { ciphertext, tag } = file;
  return createHash("sha256")
    .update(JSON.stringify({ ...header(file as VaultFile), ciphertext, tag }))
    .digest("hex");
}

function deriveKey(
  password: string,
  salt: Buffer,
  params: { N: number; r: number; p: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    // maxmem must exceed 128 * N * r bytes, or Node refuses.
    const maxmem = 256 * params.N * params.r;
    scrypt(
      password.normalize("NFKC"),
      salt,
      SCRYPT.keyLength,
      { ...params, maxmem },
      (error, key) => {
        if (error === null) {
          resolve(key);
        } else {
          reject(error);
        }
      },
    );
  });
}

export interface EncryptOptions {
  /** Which seed it holds. Development unless said otherwise. */
  readonly kind?: VaultKind;
  /** Lower scrypt cost, for tests only. */
  readonly testingCost?: number;
}

/** Encrypts the mnemonic's entropy with a password. */
export async function encryptVault(
  entropy: Uint8Array,
  password: string,
  options: EncryptOptions = {},
): Promise<VaultFile> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Use a password of at least ${String(MIN_PASSWORD_LENGTH)} characters.`);
  }
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const params = { N: options.testingCost ?? SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p };
  const head = {
    format: "hilo-vault" as const,
    version: 1 as const,
    kind: options.kind ?? "development",
    kdf: { name: "scrypt" as const, ...params, salt: salt.toString("base64") },
    cipher: { name: "aes-256-gcm" as const, iv: iv.toString("base64") },
  };
  const key = await deriveKey(password, salt, params);
  try {
    const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
    cipher.setAAD(additionalData(head));
    const ciphertext = Buffer.concat([cipher.update(entropy), cipher.final()]);
    const body = {
      ...head,
      ciphertext: ciphertext.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
    };
    return { ...body, checksum: checksumOf(body) };
  } finally {
    key.fill(0);
  }
}

/** Parses vault file text, telling damage and the other vault's file apart from a wrong password. */
export function parseVault(text: string, kind: VaultKind = "development"): VaultFile {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new VaultDamagedError("not valid JSON");
  }
  const parsed = VaultFileSchema.safeParse(json);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw new VaultDamagedError(`field ${issue?.path.join(".") ?? "?"} is invalid`);
  }
  if (checksumOf(parsed.data) !== parsed.data.checksum) {
    throw new VaultDamagedError("checksum mismatch");
  }
  if (parsed.data.kind !== kind) {
    throw new WrongVaultKindError(kind, parsed.data.kind);
  }
  return parsed.data;
}

/** Decrypts the entropy. Throws WrongPasswordError when authentication fails. */
export async function decryptVault(file: VaultFile, password: string): Promise<Uint8Array> {
  const { kdf, cipher: params } = file;
  const key = await deriveKey(password, Buffer.from(kdf.salt, "base64"), kdf);
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(params.iv, "base64"), {
      authTagLength: TAG_BYTES,
    });
    decipher.setAAD(additionalData(file));
    decipher.setAuthTag(Buffer.from(file.tag, "base64"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(file.ciphertext, "base64")),
      decipher.final(),
    ]);
    const entropy = new Uint8Array(plain);
    plain.fill(0);
    return entropy;
  } catch {
    // The checksum matched, so the file is intact and the password is what failed.
    throw new WrongPasswordError();
  } finally {
    key.fill(0);
  }
}
