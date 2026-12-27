import type { SolanaAddress } from "@hilo/graph";
import { address, type Address, type Instruction } from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { ByteReader, borshString, bytes, u128, u16, u32, u64 } from "./borsh";
import {
  addressBytes,
  ataOf,
  instruction,
  pda,
  readAddress,
  startsWith,
  type Meta,
} from "./instruction";
import { WRAPPED_SOL_MINT } from "./programs";
import { openAccount, withWrappedSol } from "./wrapped-sol";

/**
 * Meteora's Dynamic Bonding Curve and the step that moves its tokens to DAMM v2. Hand-encoded from
 * the IDL in @meteora-ag/dynamic-bonding-curve-sdk 2.0.1 (MIT), which `dbc.test.ts` compares it
 * with. Hilo uses its Token-2022 tokens paired with SOL.
 */

/** Source: the SDK's idl.json (`address`) and https://docs.meteora.ag/developer-guides/dbc.md. */
export const DBC_PROGRAM_ADDRESS = address("dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN");
/** Source: idl.json, `swap2.pool_authority`. */
const POOL_AUTHORITY = address("FhVo3mqL8PW5pH5U2CN4XE33DokiyZnUwuGpH2hmHLuM");
/** Source: idl.json, `migration_damm_v2.amm_program`. */
const DAMM_V2_PROGRAM = address("cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG");
/**
 * DAMM v2's settings account for each migration fee option.
 * Source: `DAMM_V2_MIGRATION_FEE_ADDRESS` in the SDK's src/constants.ts.
 */
const DAMM_V2_SETTINGS = [
  "7F6dnUcRuyM2TwR8myT1dYypFXpPSxqwKNSFNkxyNESd",
  "2nHK1kju6XjphBLbNxpM5XRGFj7p9U8vvNzyZiha1z6k",
  "Hv8Lmzmnju6m7kcokVKvwqz7QPmdX9XfKjJsXz8RXcjp",
  "2c4cYd4reUYVRAB9kUUkrq55VPyy2FNQ3FDL4o12JXmq",
  "AkmQWebAwFvWk55wBoCr5D62C6VVDTzi84NJuD9H7cFD",
  "DbCRBj8McvPYHJG1ukj8RE15h2dCNUdTAESG49XpQ44u",
  "A8gMrEPJkacWkcb3DGwtJwTe16HktSEfvwtuDh2MCtck",
].map((each) => address(each));
const CUSTOM_FEE = 6;
const WSOL = address(WRAPPED_SOL_MINT);

/** The first 8 bytes of each instruction's data. */
export const DBC_INSTRUCTIONS = {
  createConfig: [201, 207, 243, 114, 75, 111, 47, 189],
  createPool: [169, 118, 51, 78, 145, 110, 220, 155],
  swap2: [65, 75, 63, 76, 235, 91, 91, 136],
  graduate: [156, 169, 230, 103, 53, 228, 80, 64],
} as const;

const ACCOUNTS = {
  config: [26, 108, 14, 123, 116, 230, 129, 43],
  pool: [213, 224, 5, 209, 98, 69, 119, 92],
} as const;

export async function dbcPoolAddress(config: string, mint: string): Promise<Address> {
  return pda(DBC_PROGRAM_ADDRESS, "pool", addressBytes(config), ...pairOf(mint));
}

/** The two mints as both programs order them in an address: the larger first. */
function pairOf(mint: string): [Uint8Array, Uint8Array] {
  const a = addressBytes(mint);
  const b = addressBytes(WSOL);
  const i = a.findIndex((byte, at) => byte !== b[at]);
  return (a[i] ?? 0) > (b[i] ?? 0) ? [a, b] : [b, a];
}

const vaultOf = (program: Address, mint: string, pool: string): Promise<Address> =>
  pda(program, "token_vault", addressBytes(mint), addressBytes(pool));
const eventsOf = (program: Address): Promise<Address> => pda(program, "__event_authority");

// --- Accounts ---

export interface DbcConfig {
  readonly solPaired: boolean;
  /** Who takes the trading fees. */
  readonly feeClaimer: Address;
  readonly token2022: boolean;
  /** Whether it graduates to DAMM v2, not to Meteora's older exchange. */
  readonly toDammV2: boolean;
  readonly decimals: number;
  /** Fee of a trade, in parts per billion, before any time-based extra. */
  readonly feeNumerator: bigint;
  /** Lamports the curve must take to graduate. */
  readonly threshold: bigint;
  /** Raw supply when the token is created. 0 when the curve decides it. */
  readonly supply: bigint;
  /** Which DAMM v2 settings the new pool uses. */
  readonly feeOption: number;
  /** All the pool's liquidity belongs to one side, so one position is enough. */
  readonly onePosition: boolean;
}

export function decodeDbcConfig(data: Uint8Array): DbcConfig | undefined {
  if (!startsWith(data, ACCOUNTS.config)) {
    return undefined;
  }
  const r = new ByteReader(data, 8);
  const quote = readAddress(r);
  const feeClaimer = readAddress(r);
  r.take(32); // leftover receiver
  const feeNumerator = r.u64();
  // The rest of the base fee (24), the dynamic fee (48), two vestings (2 x 16), transfer fee (16).
  r.take(24 + 48 + 32 + 16);
  r.u8(); // collect fee mode
  const toDammV2 = r.u8() === 1;
  r.u8(); // activation type
  const decimals = r.u8();
  r.u8(); // version
  const token2022 = r.u8() === 1;
  r.u8(); // quote token flag
  const partner = r.u8() + r.u8();
  const creator = r.u8() + r.u8();
  const feeOption = r.u8();
  // Fixed supply, creator's share, update authority, migration fees, padding, tokens on the curve.
  r.take(5 + 7 + 8);
  const threshold = r.u64();
  // Tokens for the pool, its price, the locked vesting.
  r.take(8 + 16 + 48);
  return {
    solPaired: quote === WSOL,
    feeClaimer,
    token2022,
    toDammV2,
    decimals,
    feeNumerator,
    threshold,
    supply: r.u64(),
    feeOption,
    onePosition: partner === 0 || creator === 0,
  };
}

export interface DbcPool {
  readonly config: Address;
  readonly mint: Address;
  /** Lamports raised so far. */
  readonly raised: bigint;
  /** Square root of the price in raw units, as a 64.64 fixed-point number. */
  readonly sqrtPrice: bigint;
  readonly graduated: boolean;
  /** The curve sold out. */
  readonly complete: boolean;
}

export function decodeDbcPool(data: Uint8Array): DbcPool | undefined {
  if (!startsWith(data, ACCOUNTS.pool)) {
    return undefined;
  }
  const r = new ByteReader(data, 8);
  r.take(64); // volatility tracker
  const config = readAddress(r);
  r.take(32); // creator
  const mint = readAddress(r);
  r.take(32 + 32 + 8); // vaults, base reserve
  const raised = r.u64();
  r.take(4 * 8); // fees
  const sqrtPrice = r.u128();
  r.take(8 + 1); // activation point, pool type
  const graduated = r.bool();
  r.take(2);
  return { config, mint, raised, sqrtPrice, graduated, complete: r.u8() > 0 };
}

// --- Instructions ---

/** A simple curve: 1 billion tokens with 6 decimals. */
export const DBC_PRESET = {
  decimals: 6,
  supply: 1_000_000_000_000_000n,
  /** The curve sells 75 % of it, and 20 % starts the pool. The rest is the curve's margin. */
  soldPct: 75n,
  poolPct: 20n,
  /** 1 %, on the curve and later in the pool. */
  feeNumerator: 10_000_000n,
  poolFeeBps: 100,
} as const;
/** Source: the SDK's src/constants.ts. */
const MAX_SQRT_PRICE = 79_226_673_521_066_979_257_578_248_091n;

function sqrt(n: bigint): bigint {
  let x = 1n << BigInt((n.toString(2).length + 1) >> 1);
  for (;;) {
    const next = (x + n / x) >> 1n;
    if (next >= x) {
      return x;
    }
    x = next;
  }
}

/**
 * The preset's curve, as the program wants it: square roots of prices as 64.64 numbers. It is one
 * constant-product segment that takes `threshold` lamports for 75 % of the supply and ends at the
 * price the pool opens with (`threshold` for 20 %). What is left covers rounding.
 */
export function dbcPresetCurve(threshold: bigint): {
  readonly start: bigint;
  readonly points: readonly { readonly sqrtPrice: bigint; readonly liquidity: bigint }[];
} {
  const { supply, soldPct, poolPct } = DBC_PRESET;
  const pool = (supply * poolPct) / 100n;
  const sold = (supply * soldPct) / 100n;
  const end = sqrt((threshold << 128n) / pool);
  const start = (end * pool) / sold + 1n;
  const spare = supply - pool - sold - supply / 1_000n;
  return {
    start,
    points: [
      { sqrtPrice: end, liquidity: (threshold << 128n) / (end - start) + 1n },
      {
        sqrtPrice: MAX_SQRT_PRICE,
        liquidity: (spare * end * MAX_SQRT_PRICE) / (MAX_SQRT_PRICE - end),
      },
    ],
  };
}

/**
 * Creates the preset's configuration account, which any number of tokens can use. `user` gets the
 * trading fees; the pool's liquidity stays locked for good.
 */
export async function dbcCreatePreset(input: {
  readonly config: SolanaAddress;
  readonly user: SolanaAddress;
  readonly threshold: bigint;
}): Promise<Instruction> {
  const { supply, decimals, feeNumerator, poolFeeBps } = DBC_PRESET;
  const { start, points } = dbcPresetCurve(input.threshold);
  const user = address(input.user);
  const noVesting = bytes([0], u16(0), u16(0), u32(0), u32(0));
  return instruction(
    DBC_PROGRAM_ADDRESS,
    [
      [address(input.config), "ws"],
      user,
      user,
      WSOL,
      [user, "ws"],
      SYSTEM_PROGRAM_ADDRESS,
      await eventsOf(DBC_PROGRAM_ADDRESS),
      DBC_PROGRAM_ADDRESS,
    ],
    bytes(
      DBC_INSTRUCTIONS.createConfig,
      // Trading fee: flat, with no dynamic part.
      u64(feeNumerator),
      u16(0),
      u64(0n),
      u64(0n),
      [0],
      [0],
      // Fees in SOL; to DAMM v2; activation by slot; Token-2022.
      [0, 1, 0, 1, decimals],
      // All the liquidity is the partner's (`user`), permanently locked.
      [0, 100, 0, 0],
      u64(input.threshold),
      u128(start),
      // No tokens locked for later.
      ...[0n, 0n, 0n, 0n, 0n].map(u64),
      [CUSTOM_FEE],
      [1],
      u64(supply),
      u64(supply),
      // Nothing extra for a token's creator; nobody can change its name.
      [0, 1],
      // No fee for graduating.
      [0, 0],
      // The pool's fee.
      [0, 0],
      u16(poolFeeBps),
      // Creating a token costs no extra.
      u64(0n),
      noVesting,
      noVesting,
      // A flat fee in the pool too.
      [0],
      u16(0),
      u16(0),
      u32(0),
      u64(0n),
      [0],
      u16(0),
      [0, 0],
      u32(points.length),
      ...points.flatMap(({ sqrtPrice, liquidity }) => [u128(sqrtPrice), u128(liquidity)]),
    ),
  );
}

/** A new Token-2022 token on the curve of `config`. */
export async function dbcCreateToken(input: {
  readonly config: SolanaAddress;
  readonly mint: SolanaAddress;
  readonly user: SolanaAddress;
  readonly name: string;
  readonly symbol: string;
  readonly uri: string;
}): Promise<Instruction> {
  const { config, mint } = input;
  const user = address(input.user);
  const pool = await dbcPoolAddress(config, mint);
  return instruction(
    DBC_PROGRAM_ADDRESS,
    [
      address(config),
      POOL_AUTHORITY,
      [user, "s"],
      [address(mint), "ws"],
      WSOL,
      [pool, "w"],
      [await vaultOf(DBC_PROGRAM_ADDRESS, mint, pool), "w"],
      [await vaultOf(DBC_PROGRAM_ADDRESS, WSOL, pool), "w"],
      [user, "ws"],
      TOKEN_PROGRAM_ADDRESS,
      TOKEN_2022_PROGRAM_ADDRESS,
      SYSTEM_PROGRAM_ADDRESS,
      await eventsOf(DBC_PROGRAM_ADDRESS),
      DBC_PROGRAM_ADDRESS,
    ],
    bytes(
      DBC_INSTRUCTIONS.createPool,
      borshString(input.name),
      borshString(input.symbol),
      borshString(input.uri),
    ),
  );
}

/**
 * A trade on the curve, against SOL. A buy that would pass the end of the curve takes what is left
 * and keeps the rest of the SOL.
 */
export async function dbcTrade(input: {
  readonly side: "buy" | "sell";
  readonly config: SolanaAddress;
  readonly mint: SolanaAddress;
  readonly user: SolanaAddress;
  readonly amount: bigint;
  readonly minOut: bigint;
}): Promise<Instruction[]> {
  const mint = address(input.mint);
  const user = address(input.user);
  const pool = await dbcPoolAddress(input.config, mint);
  const tokens = await ataOf(user, mint, "token-2022");
  const wrapped = await ataOf(user, WSOL, "token");
  const buys = input.side === "buy";
  const [from, to] = buys ? [wrapped, tokens] : [tokens, wrapped];
  const trade = instruction(
    DBC_PROGRAM_ADDRESS,
    [
      POOL_AUTHORITY,
      address(input.config),
      [pool, "w"],
      [from, "w"],
      [to, "w"],
      [await vaultOf(DBC_PROGRAM_ADDRESS, mint, pool), "w"],
      [await vaultOf(DBC_PROGRAM_ADDRESS, WSOL, pool), "w"],
      mint,
      WSOL,
      [user, "s"],
      TOKEN_2022_PROGRAM_ADDRESS,
      TOKEN_PROGRAM_ADDRESS,
      DBC_PROGRAM_ADDRESS, // no referral
      await eventsOf(DBC_PROGRAM_ADDRESS),
      DBC_PROGRAM_ADDRESS,
    ],
    // Mode 0 trades exactly the amount, 1 as much of it as the curve takes.
    bytes(DBC_INSTRUCTIONS.swap2, u64(input.amount), u64(input.minOut), [buys ? 1 : 0]),
  );
  return withWrappedSol(user, buys ? input.amount : 0n, [
    ...(buys ? [await openAccount(user, mint, "token-2022")] : []),
    trade,
  ]);
}

/**
 * Moves a sold-out curve to a new DAMM v2 pool. Any wallet may, and pays for the accounts.
 * `position` is the new NFT that stands for the pool's liquidity; it goes to the program, as the
 * configuration says. The last account is not in the IDL: it is in the SDK's `migrateToDammV2`.
 */
export async function dbcGraduate(input: {
  readonly configAddress: SolanaAddress;
  readonly config: DbcConfig;
  readonly mint: SolanaAddress;
  readonly user: SolanaAddress;
  readonly position: SolanaAddress;
}): Promise<Instruction> {
  const settings = DAMM_V2_SETTINGS[input.config.feeOption];
  if (settings === undefined) {
    throw new Error("Unknown DAMM v2 settings.");
  }
  const mint = address(input.mint);
  const position = address(input.position);
  const curve = await dbcPoolAddress(input.configAddress, mint);
  const pool = await pda(DAMM_V2_PROGRAM, "pool", addressBytes(settings), ...pairOf(mint));
  const none: Meta = DBC_PROGRAM_ADDRESS;
  return instruction(
    DBC_PROGRAM_ADDRESS,
    [
      [curve, "w"],
      await pda(DBC_PROGRAM_ADDRESS, "damm_v2", addressBytes(curve)),
      address(input.configAddress),
      [POOL_AUTHORITY, "w"],
      [pool, "w"],
      [position, "ws"],
      [await pda(DAMM_V2_PROGRAM, "position_nft_account", addressBytes(position)), "w"],
      [await pda(DAMM_V2_PROGRAM, "position", addressBytes(position)), "w"],
      none, // no second position
      none,
      none,
      await pda(DAMM_V2_PROGRAM, "pool_authority"),
      DAMM_V2_PROGRAM,
      [mint, "w"],
      [WSOL, "w"],
      [await vaultOf(DAMM_V2_PROGRAM, mint, pool), "w"],
      [await vaultOf(DAMM_V2_PROGRAM, WSOL, pool), "w"],
      [await vaultOf(DBC_PROGRAM_ADDRESS, mint, curve), "w"],
      [await vaultOf(DBC_PROGRAM_ADDRESS, WSOL, curve), "w"],
      [address(input.user), "ws"],
      TOKEN_2022_PROGRAM_ADDRESS,
      TOKEN_PROGRAM_ADDRESS,
      TOKEN_2022_PROGRAM_ADDRESS,
      await eventsOf(DAMM_V2_PROGRAM),
      SYSTEM_PROGRAM_ADDRESS,
      settings,
    ],
    bytes(DBC_INSTRUCTIONS.graduate),
  );
}
