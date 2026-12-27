import { encodeBase58 } from "@hilo/graph";
import { address } from "@solana/kit";
import { describe, expect, it } from "vitest";
import { cleanName, decodeMetaplexMetadata } from "./token-metadata";

/** A MetadataV1 account as mpl-token-metadata lays it out, names padded with NULs. */
function metadataAccount(name: string, symbol: string, key = 4): Uint8Array {
  const pad = (text: string, size: number): number[] => {
    const bytes = Array.from(new TextEncoder().encode(text));
    return [...bytes, ...new Array<number>(Math.max(0, size - bytes.length)).fill(0)];
  };
  const borsh = (bytes: number[]): number[] => [
    bytes.length & 0xff,
    (bytes.length >> 8) & 0xff,
    0,
    0,
    ...bytes,
  ];
  return Uint8Array.from([
    key,
    ...new Array<number>(64).fill(7),
    ...borsh(pad(name, 32)),
    ...borsh(pad(symbol, 10)),
    ...borsh(pad("https://example.com/x.json", 200)),
    0, // seller fee
    0,
    1, // one creator
    1,
    0,
    0,
    0,
    ...new Array<number>(34).fill(9),
    0, // primary sale
    1, // mutable
  ]);
}

describe("Metaplex token metadata", () => {
  it("reads the name and symbol, without the padding", () => {
    expect(decodeMetaplexMetadata(metadataAccount("USD Coin", "USDC"))).toEqual({
      name: "USD Coin",
      symbol: "USDC",
      updateAuthority: address(encodeBase58(new Uint8Array(32).fill(7))),
      mutable: true,
    });
  });

  it("refuses other account kinds and truncated or oversized data", () => {
    expect(decodeMetaplexMetadata(metadataAccount("A", "B", 6))).toBeUndefined();
    expect(decodeMetaplexMetadata(metadataAccount("A", "B").slice(0, 70))).toBeUndefined();
    const huge = metadataAccount("A", "B");
    huge[65] = 0xff;
    huge[66] = 0xff;
    expect(decodeMetaplexMetadata(huge)).toBeUndefined();
  });

  it("strips control and bidi characters a token could use to fake its name", () => {
    expect(cleanName("US‮DC\u0000\u0000")).toBe("USDC");
    expect(cleanName("⁦Sol⁩ Token\n")).toBe("Sol Token");
    expect(cleanName("  Bonk 🐕 ")).toBe("Bonk 🐕");
  });
});
