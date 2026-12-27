import { PYTH_FEEDS, type PythAsset } from "../solana/pyth";

/** A Pyth `PriceUpdateV2` account as the receiver program writes it, for tests. */
export function pythPriceUpdate(
  asset: PythAsset,
  { price = 5_785_362_593n, exponent = -8, publishTime = 1_798_000_000, level = 1 } = {},
): Uint8Array {
  const data = new Uint8Array(134);
  const view = new DataView(data.buffer);
  data.set([34, 241, 35, 99, 157, 126, 244, 205], 0);
  data[40] = level;
  const at = level === 1 ? 41 : 42;
  data.set(
    Uint8Array.from(PYTH_FEEDS[asset].match(/../g) ?? [], (byte) => Number.parseInt(byte, 16)),
    at,
  );
  view.setBigInt64(at + 32, price, true);
  view.setBigUint64(at + 40, 1_000_000n, true);
  view.setInt32(at + 48, exponent, true);
  view.setBigInt64(at + 52, BigInt(publishTime), true);
  return data;
}
