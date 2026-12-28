import type { SolanaAddress } from "@hilo/graph";
import { address, getProgramDerivedAddress, type Address } from "@solana/kit";
import { USDC_MINT, WRAPPED_SOL_MINT } from "./programs";

/**
 * Pyth's price feeds on Solana, read from their accounts: no API, no key, the same RPC as
 * everything else.
 *
 * Program IDs: https://docs.pyth.network/pro/contract-addresses and `declare_id!` in
 * pyth-network/pyth-crosschain, target_chains/solana/pyth_solana_receiver_sdk/src/lib.rs (read on
 * 2026-12-21). The same on mainnet and devnet.
 */
export const PYTH_RECEIVER_PROGRAM = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ" as Address;
export const PYTH_PUSH_ORACLE_PROGRAM = "pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT" as Address;

/**
 * Feed IDs, from https://hermes.pyth.network/v2/price_feeds?query=<SYMBOL>&asset_type=crypto
 * (symbols "Crypto.SOL/USD" and so on, read on 2026-12-21). Checked again on 2026-12-28 against
 * https://docs.pyth.network/pro/price-feed-ids and https://docs.pyth.network/pro/sponsored-feeds, with
 * the account of each, and read on mainnet (ADR-0028, "Price feeds").
 */
export const PYTH_FEEDS = {
  SOL: "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  USDC: "eaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a",
  USDT: "2b89b9dc8fdf9f34709a5b106b472f0f39bb6ca9ce04b0fd7f2e971688e2e53b",
  ETH: "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
} as const;
export type PythAsset = keyof typeof PYTH_FEEDS;

/**
 * USDT on Solana mainnet. Source: Tether's "Supported protocols",
 * https://tether.to/en/supported-protocols/ (read on 2026-12-21).
 */
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB" as SolanaAddress;
/**
 * Ether bridged by Wormhole ("Ether (Portal)", 8 decimals). Source: Wormhole's token list,
 * https://github.com/wormhole-foundation/wormhole-token-list/blob/main/content/dest_solana.md
 * (read on 2026-12-21; the repository is archived). BTC has no mint here: Coinbase's cbBTC pages
 * could not be read, and an address is never typed from memory (ADR-0020).
 */
export const PORTAL_ETH_MINT = "7vfCXTUXx5WJV5JADk17DUJ4ksgau7utNKj4b963voxs" as SolanaAddress;

/** Which feed prices a mint in US dollars. These mints exist on mainnet, and so on the fork. */
const MINT_FEEDS: Readonly<Record<string, PythAsset>> = {
  native: "SOL",
  [WRAPPED_SOL_MINT]: "SOL",
  [USDC_MINT]: "USDC",
  [USDT_MINT]: "USDT",
  [PORTAL_ETH_MINT]: "ETH",
};

export function pythAssetOf(mint: SolanaAddress | "native"): PythAsset | undefined {
  return MINT_FEEDS[mint];
}

/** Stablecoins move little, and Pyth updates them less often on devnet: about once an hour. */
export function isStable(asset: PythAsset): boolean {
  return asset === "USDC" || asset === "USDT";
}

/**
 * A sponsored feed's account: seeds `[shard as u16 little-endian, feed id]` under the push oracle
 * program (`seeds = [&shard_id.to_le_bytes(), &feed_id]` in
 * target_chains/solana/programs/pyth-push-oracle/src/lib.rs). Pyth's sponsored feeds use shard 0.
 */
export async function pythFeedAccount(asset: PythAsset, shard = 0): Promise<Address> {
  const id = PYTH_FEEDS[asset];
  const feed = Uint8Array.from(id.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
  const [account] = await getProgramDerivedAddress({
    programAddress: address(PYTH_PUSH_ORACLE_PROGRAM),
    seeds: [Uint8Array.of(shard & 0xff, shard >> 8), feed],
  });
  return account;
}

/** Anchor's discriminator of `PriceUpdateV2`: the first 8 bytes of sha256("account:PriceUpdateV2"). */
const PRICE_UPDATE_V2 = Uint8Array.of(34, 241, 35, 99, 157, 126, 244, 205);

export interface PythPrice {
  /** The price is `price × 10^exponent` US dollars. */
  readonly price: bigint;
  readonly exponent: number;
  /** Confidence interval, in the same units. */
  readonly conf: bigint;
  /** Seconds since the Unix epoch. */
  readonly publishTime: number;
}

/**
 * Decodes a `PriceUpdateV2` account (pyth_solana_receiver_sdk/src/price_update.rs, with
 * `PriceFeedMessage` from pythnet_sdk/src/messages.rs): discriminator, write authority, a Borsh
 * enum `VerificationLevel` (Partial carries one more byte), then the message. Returns undefined
 * for anything else, for another feed, or for a partly verified update.
 */
export function decodePythPrice(data: Uint8Array, asset: PythAsset): PythPrice | undefined {
  if (data.length < 133 || !PRICE_UPDATE_V2.every((byte, i) => data[i] === byte)) {
    return undefined;
  }
  // 0 = Partial { num_signatures: u8 }, 1 = Full.
  if (data[40] !== 1) {
    return undefined;
  }
  const at = 41;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const feed = Array.from(data.subarray(at, at + 32), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (feed !== PYTH_FEEDS[asset]) {
    return undefined;
  }
  const price = view.getBigInt64(at + 32, true);
  const conf = view.getBigUint64(at + 40, true);
  const exponent = view.getInt32(at + 48, true);
  const publishTime = Number(view.getBigInt64(at + 52, true));
  return price > 0n ? { price, exponent, conf, publishTime } : undefined;
}
