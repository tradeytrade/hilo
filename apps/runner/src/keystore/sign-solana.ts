import { ed25519 } from "@noble/curves/ed25519.js";

/**
 * Signs a compiled Solana message with a private key held in bytes (the caller wipes it). Ed25519
 * signatures are deterministic. Only the keystore may call this (write-paths.test.ts, ESLint).
 */
export function ed25519SignWithKey(privateKey: Uint8Array, messageBytes: Uint8Array): Uint8Array {
  return ed25519.sign(messageBytes, privateKey);
}

/** The public key of a private key held in bytes: a Solana account's address. */
export function ed25519PublicKey(privateKey: Uint8Array): Uint8Array {
  return ed25519.getPublicKey(privateKey);
}
