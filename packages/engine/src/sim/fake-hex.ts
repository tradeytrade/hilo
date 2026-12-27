import { encodeBase58 } from "@hilo/graph";

/** Deterministic hex text for simulated addresses and hashes (FNV-1a). Not cryptographic. */
export function fakeHex(seed: string, length: number): string {
  let hex = "";
  for (let block = 0; hex.length < length; block += 1) {
    let hash = 0x811c9dc5;
    for (const char of `${String(block)}:${seed}`) {
      hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 0x01000193);
    }
    hex += (hash >>> 0).toString(16).padStart(8, "0");
  }
  return hex.slice(0, length);
}

/** Deterministic base58 text of `bytes` bytes, for simulated Solana addresses and signatures. */
export function fakeBase58(seed: string, bytes: number): string {
  const hex = fakeHex(seed, bytes * 2);
  return encodeBase58(
    Uint8Array.from({ length: bytes }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16)),
  );
}
