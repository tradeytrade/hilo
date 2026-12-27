/** The few Borsh shapes Hilo encodes by hand, for programs without a Kit client (ADR-0023 §2). */

type Part = Uint8Array | readonly number[];

export function bytes(...parts: readonly Part[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function integer(size: number, value: bigint): Uint8Array {
  if (value < 0n || value >= 1n << BigInt(size * 8)) {
    throw new RangeError(`${value.toString()} does not fit in ${String(size)} bytes.`);
  }
  const out = new Uint8Array(size);
  for (let i = 0, rest = value; i < size; i += 1, rest >>= 8n) {
    out[i] = Number(rest & 0xffn);
  }
  return out;
}

export const u16 = (value: number): Uint8Array => integer(2, BigInt(value));
export const u32 = (value: number): Uint8Array => integer(4, BigInt(value));
export const u64 = (value: bigint): Uint8Array => integer(8, value);
export const u128 = (value: bigint): Uint8Array => integer(16, value);

export function borshString(text: string): Uint8Array {
  const encoded = new TextEncoder().encode(text);
  return bytes(u32(encoded.length), encoded);
}

/** Reads little-endian fields in order, and fails on data that is too short. */
export class ByteReader {
  readonly #view: DataView;
  offset: number;

  constructor(
    readonly data: Uint8Array,
    offset = 0,
  ) {
    this.#view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.offset = offset;
  }

  take(size: number): Uint8Array {
    if (this.offset + size > this.data.length) {
      throw new RangeError("The account holds less data than expected.");
    }
    const part = this.data.subarray(this.offset, this.offset + size);
    this.offset += size;
    return part;
  }

  u8(): number {
    return this.take(1)[0] ?? 0;
  }

  bool(): boolean {
    return this.u8() !== 0;
  }

  u16(): number {
    this.take(2);
    return this.#view.getUint16(this.offset - 2, true);
  }

  u32(): number {
    this.take(4);
    return this.#view.getUint32(this.offset - 4, true);
  }

  u64(): bigint {
    this.take(8);
    return this.#view.getBigUint64(this.offset - 8, true);
  }

  u128(): bigint {
    const low = this.u64();
    return low | (this.u64() << 64n);
  }
}
