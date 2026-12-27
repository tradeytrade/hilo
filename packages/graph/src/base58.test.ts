import { describe, expect, it } from "vitest";
import { decodeBase58, encodeBase58, isBase58OfLength } from "./base58";

describe("base58", () => {
  it("decodes well-known Solana addresses to 32 bytes", () => {
    // The System Program is 32 zero bytes.
    expect(decodeBase58("11111111111111111111111111111111")).toEqual(new Uint8Array(32));
    expect(isBase58OfLength("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", 32)).toBe(true);
    expect(isBase58OfLength("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", 32)).toBe(true);
  });

  it("round-trips bytes, keeping leading zeros", () => {
    const bytes = Uint8Array.from([0, 0, 1, 2, 255, 128, 7]);
    expect(decodeBase58(encodeBase58(bytes))).toEqual(bytes);
    expect(encodeBase58(Uint8Array.from([0, 0]))).toBe("11");
    expect(encodeBase58(Uint8Array.from([]))).toBe("");
  });

  it("matches a reference encoding", () => {
    // "Hello World!" in base58 (Bitcoin alphabet).
    const hello = Uint8Array.from([72, 101, 108, 108, 111, 32, 87, 111, 114, 108, 100, 33]);
    expect(encodeBase58(hello)).toBe("2NEpo7TZRRrLZSi2U");
  });

  it("rejects characters outside the alphabet and wrong lengths", () => {
    expect(decodeBase58("0OIl")).toBeUndefined();
    expect(isBase58OfLength("0x1234", 32)).toBe(false);
    expect(isBase58OfLength("", 32)).toBe(false);
    expect(isBase58OfLength("1111", 32)).toBe(false);
    expect(isBase58OfLength("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", 64)).toBe(false);
  });
});
