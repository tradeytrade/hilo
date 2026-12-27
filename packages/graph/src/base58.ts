const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const INDEX = new Map(Array.from(ALPHABET, (char, i) => [char, BigInt(i)]));

/**
 * Decodes base58 (Bitcoin alphabet, as Solana uses) into bytes, or `undefined` when the text has a
 * character outside the alphabet. Leading "1"s are leading zero bytes.
 */
export function decodeBase58(text: string): Uint8Array | undefined {
  let value = 0n;
  for (const char of text) {
    const digit = INDEX.get(char);
    if (digit === undefined) {
      return undefined;
    }
    value = value * 58n + digit;
  }
  const bytes: number[] = [];
  for (; value > 0n; value >>= 8n) {
    bytes.unshift(Number(value & 0xffn));
  }
  const zeros = /^1*/.exec(text)?.[0].length ?? 0;
  return Uint8Array.from([...new Array<number>(zeros).fill(0), ...bytes]);
}

/** Encodes bytes as base58 (the inverse of `decodeBase58`). */
export function encodeBase58(bytes: Uint8Array): string {
  let value = 0n;
  for (const byte of bytes) {
    value = (value << 8n) + BigInt(byte);
  }
  let text = "";
  for (; value > 0n; value /= 58n) {
    text = (ALPHABET[Number(value % 58n)] ?? "") + text;
  }
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) {
    zeros += 1;
  }
  return "1".repeat(zeros) + text;
}

/** True when `text` is base58 that decodes to exactly `length` bytes. */
export function isBase58OfLength(text: string, length: number): boolean {
  // Cheap bound first: 32 bytes are at most 44 characters, 64 bytes at most 88.
  if (text.length === 0 || text.length > Math.ceil(length * 1.37) + 1) {
    return false;
  }
  return decodeBase58(text)?.length === length;
}
