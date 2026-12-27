import { encodeBase58 } from "@hilo/graph";
import { ed25519 } from "@noble/curves/ed25519.js";
import { HDKey } from "@scure/bip32";
import { mnemonicToEntropy, mnemonicToSeedSync } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { ACCOUNT_PATH, HdWallets } from "../keystore/derivation";

export interface Secret {
  readonly name: string;
  readonly text: string;
  /** Raw bytes, for binary files such as the database. */
  readonly bytes?: Uint8Array;
}

/** Everything that must never leave the keystore, in the forms it could leak in. */
export function secretsOf(words: readonly string[], password: string, wallets = 5): Secret[] {
  const phrase = words.join(" ");
  const entropy = mnemonicToEntropy(phrase, wordlist);
  const seed = mnemonicToSeedSync(phrase);
  const hd = new HdWallets(seed);
  const account = HDKey.fromMasterSeed(seed).derive(ACCOUNT_PATH);
  const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
  const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");
  const secrets: Secret[] = [
    { name: "mnemonic", text: phrase },
    // Any three consecutive words: a partial leak is still a leak.
    ...words.slice(0, -2).map((_, i) => ({
      name: `words ${String(i + 1)}-${String(i + 3)}`,
      text: words.slice(i, i + 3).join(" "),
    })),
    ...words.slice(0, -2).map((_, i) => ({
      name: `words ${String(i + 1)}-${String(i + 3)} as JSON`,
      text: JSON.stringify(words.slice(i, i + 3)).slice(1, -1),
    })),
    // Single words next to their position, as backup answers travel: {"9":"word"}.
    ...words.map((word, i) => ({
      name: `answer ${String(i + 1)}`,
      text: `"${String(i + 1)}":"${word}"`,
    })),
    { name: "entropy hex", text: hex(entropy), bytes: entropy },
    { name: "entropy base64", text: b64(entropy) },
    { name: "seed hex", text: hex(seed), bytes: seed },
    { name: "seed base64", text: b64(seed) },
    { name: "account xprv", text: account.privateExtendedKey },
    { name: "password", text: password },
  ];
  for (let index = 0; index < wallets; index += 1) {
    hd.withPrivateKey(index, (key) => {
      secrets.push({ name: `private key ${String(index)}`, text: hex(key), bytes: key.slice() });
      secrets.push({ name: `private key ${String(index)} base64`, text: b64(key) });
    });
  }
  // Solana keys, in the forms they travel in: hex, base64, base58 of the 32-byte secret, base58
  // of the 64-byte keypair (what wallets export), and the JSON byte array of solana-keygen files.
  for (let index = 0; index < wallets; index += 1) {
    hd.solana.withPrivateKey(index, (key) => {
      const keypair = Uint8Array.from([...key, ...ed25519.getPublicKey(key)]);
      const name = `Solana private key ${String(index)}`;
      secrets.push({ name, text: hex(key), bytes: key.slice() });
      secrets.push({ name: `${name} base64`, text: b64(key) });
      secrets.push({ name: `${name} base58`, text: encodeBase58(key) });
      secrets.push({ name: `${name} keypair base58`, text: encodeBase58(keypair) });
      secrets.push({ name: `${name} keypair JSON`, text: JSON.stringify([...keypair]) });
    });
  }
  hd.wipe();
  return secrets;
}

/** Names of the secrets found in a text or a file. */
export function findSecrets(secrets: readonly Secret[], haystack: string | Buffer): string[] {
  const text = typeof haystack === "string" ? haystack : haystack.toString("latin1");
  const lower = text.toLowerCase();
  return secrets
    .filter(
      ({ text: needle, bytes }) =>
        lower.includes(needle.toLowerCase()) ||
        (typeof haystack !== "string" &&
          bytes !== undefined &&
          haystack.includes(Buffer.from(bytes))),
    )
    .map(({ name }) => name);
}
