import {
  entropyToMnemonic,
  mnemonicToEntropy,
  mnemonicToSeedSync,
  validateMnemonic,
} from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { randomBytes } from "node:crypto";

/** 32 bytes of entropy give a 24-word mnemonic (BIP-39). */
export const ENTROPY_BYTES = 32;
export const WORD_COUNT = 24;

/** New entropy from the operating system's CSPRNG. */
export function newEntropy(): Uint8Array {
  return new Uint8Array(randomBytes(ENTROPY_BYTES));
}

export function wordsOf(entropy: Uint8Array): string[] {
  return entropyToMnemonic(entropy, wordlist).split(" ");
}

export function isValidMnemonic(words: readonly string[]): boolean {
  return validateMnemonic(words.join(" "), wordlist);
}

/** The entropy behind 24 valid words (checksum included), or undefined. */
export function entropyOfWords(words: readonly string[]): Uint8Array | undefined {
  return words.length === WORD_COUNT && isValidMnemonic(words)
    ? mnemonicToEntropy(words.join(" "), wordlist)
    : undefined;
}

/** The 64-byte BIP-39 seed. Hilo never uses a passphrase. */
export function seedOf(entropy: Uint8Array): Uint8Array {
  return mnemonicToSeedSync(entropyToMnemonic(entropy, wordlist));
}
