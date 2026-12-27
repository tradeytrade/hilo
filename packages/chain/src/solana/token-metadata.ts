import {
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
} from "@solana/kit";
import { ByteReader } from "./borsh";
import { TOKEN_METADATA_PROGRAM_ADDRESS } from "./programs";

/** `Key::MetadataV1` in mpl-token-metadata's state/mod.rs (the fifth variant). */
const METADATA_V1 = 4;
/** Upper bounds from mpl-token-metadata (MAX_NAME_LENGTH, MAX_SYMBOL_LENGTH), with slack. */
const MAX_NAME = 64;
const MAX_SYMBOL = 32;
const MAX_URI = 256;
const CREATOR_BYTES = 34;

/** The Metaplex metadata account of a mint: seeds `["metadata", program, mint]` (pda.rs). */
export async function metadataAddress(mint: Address): Promise<Address> {
  const [pda] = await getProgramDerivedAddress({
    programAddress: TOKEN_METADATA_PROGRAM_ADDRESS,
    seeds: [
      "metadata",
      getAddressEncoder().encode(TOKEN_METADATA_PROGRAM_ADDRESS),
      getAddressEncoder().encode(mint),
    ],
  });
  return pda;
}

export interface MetaplexMetadata {
  readonly name: string;
  readonly symbol: string;
  readonly updateAuthority: Address;
  /** Once false, nobody can change the metadata again. */
  readonly mutable: boolean;
}

/**
 * A Metaplex metadata account: `key: u8`, `update_authority` and `mint` (32 bytes each), `name`,
 * `symbol` and `uri` as borsh strings padded with NULs, the seller fee (u16), the optional creators
 * (34 bytes each), then `primary_sale_happened` and `is_mutable`. Returns `undefined` for anything
 * that is not a well-formed MetadataV1 account.
 */
export function decodeMetaplexMetadata(data: Uint8Array): MetaplexMetadata | undefined {
  const reader = new ByteReader(data);
  const text = (max: number): string => {
    const length = reader.u32();
    if (length > max) {
      throw new RangeError("A metadata field is too long.");
    }
    return cleanName(new TextDecoder("utf-8", { fatal: false }).decode(reader.take(length)));
  };
  try {
    if (reader.u8() !== METADATA_V1) {
      return undefined;
    }
    const updateAuthority = getAddressDecoder().decode(reader.take(32));
    reader.take(32);
    const name = text(MAX_NAME);
    const symbol = text(MAX_SYMBOL);
    text(MAX_URI);
    reader.u16();
    if (reader.bool()) {
      reader.take(reader.u32() * CREATOR_BYTES);
    }
    reader.bool();
    return { name, symbol, updateAuthority, mutable: reader.bool() };
  } catch {
    return undefined;
  }
}

/** Drops padding NULs and control characters, so a token cannot inject layout into the UI. */
export function cleanName(value: string): string {
  return Array.from(value)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0;
      return (
        code >= 0x20 &&
        !(code >= 0x7f && code <= 0x9f) &&
        !(code >= 0x202a && code <= 0x202e) &&
        !(code >= 0x2066 && code <= 0x2069)
      );
    })
    .join("")
    .trim();
}
