import type { SolanaAddress, SolanaTokenProgram } from "@hilo/graph";
import { address, type Address, type Instruction } from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  TOKEN_2022_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { ByteReader, borshString, bytes, u16, u64 } from "./borsh";
import { addressBytes, ataOf, instruction, pda, readAddress, startsWith } from "./instruction";
import { WRAPPED_SOL_MINT, tokenProgramAddress } from "./programs";
import { openAccount, withWrappedSol } from "./wrapped-sol";

/**
 * pump.fun's bonding curve and PumpSwap, the exchange its tokens graduate to. Hand-encoded from
 * their IDLs (pump.json, pump_amm.json); `pump.test.ts` checks the encodings. Documentation:
 * https://github.com/pump-fun/pump-public-docs at e244b35ba7.
 */

/** Source: pump-public-docs, docs/PUMP_PROGRAM_README.md and idl/pump.json (`address`). */
export const PUMP_PROGRAM_ADDRESS = address("6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P");
/** Source: pump-public-docs, docs/PUMP_SWAP_README.md and idl/pump_amm.json (`address`). */
export const PUMP_AMM_PROGRAM_ADDRESS = address("pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA");
/** Source: idl/pump.json, `create_v2.mayhem_program_id`. Needed even with mayhem mode off. */
const MAYHEM_PROGRAM = address("MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e");
/** Source: idl/pump.json, the program of the `fee_config` address. */
const PUMP_FEES_PROGRAM = address("pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ");
/** Source: idl/pump.json, `migrate_v2.rent`. */
const RENT_SYSVAR = address("SysvarRent111111111111111111111111111111111");
const WSOL = address(WRAPPED_SOL_MINT);

/** Fixed by the program for every coin. */
export const PUMP_DECIMALS = 6;
/** Today's size of a curve account. Older ones are shorter until their next trade. */
export const PUMP_CURVE_BYTES = 206;
/** Bytes of the account that counts a wallet's trades, opened by its first one. */
export const PUMP_ACCUMULATOR_BYTES = 137;

/** The first 8 bytes of each instruction's data. */
export const PUMP_INSTRUCTIONS = {
  createV2: [214, 144, 76, 236, 95, 139, 49, 180],
  buyExactQuoteInV3: [225, 247, 80, 30, 213, 179, 132, 136],
  sellV3: [28, 146, 222, 119, 38, 196, 105, 213],
  migrateV2: [187, 203, 18, 31, 206, 237, 254, 41],
} as const;
export const PUMP_AMM_INSTRUCTIONS = {
  buyExactQuoteInV2: [194, 171, 28, 70, 104, 77, 91, 47],
  sellV2: [93, 246, 130, 60, 231, 233, 64, 178],
} as const;

const ACCOUNTS = {
  bondingCurve: [23, 183, 248, 55, 96, 216, 172, 96],
  global: [167, 232, 232, 177, 200, 108, 114, 127],
  ammConfig: [149, 8, 156, 202, 160, 252, 176, 217],
  pool: [241, 154, 109, 4, 17, 177, 109, 188],
} as const;

export const pumpAddresses = {
  global: () => pda(PUMP_PROGRAM_ADDRESS, "global"),
  bondingCurve: (mint: string) => pda(PUMP_PROGRAM_ADDRESS, "bonding-curve", addressBytes(mint)),
  /** The pool a SOL-paired coin graduates to: index 0, created by the coin's pool authority. */
  pool: async (mint: string) =>
    pda(
      PUMP_AMM_PROGRAM_ADDRESS,
      "pool",
      u16(0),
      addressBytes(await pda(PUMP_PROGRAM_ADDRESS, "pool-authority", addressBytes(mint))),
      addressBytes(mint),
      addressBytes(WSOL),
    ),
  ammConfig: () => pda(PUMP_AMM_PROGRAM_ADDRESS, "global_config"),
  /** Opened by a wallet's first trade, at its expense. */
  accumulator: (program: Address, user: string) =>
    pda(program, "user_volume_accumulator", addressBytes(user)),
} as const;

// --- Accounts ---

export interface BondingCurve {
  readonly virtualTokens: bigint;
  readonly virtualQuote: bigint;
  /** Tokens left to sell before it graduates. */
  readonly realTokens: bigint;
  readonly complete: boolean;
  /** Old coins that pay fees back to buyers: the current trade instructions refuse them. */
  readonly cashback: boolean;
  readonly solPaired: boolean;
}

/** The curve account. Older coins have a shorter one, without the newest fields. */
export function decodeBondingCurve(data: Uint8Array): BondingCurve | undefined {
  if (!startsWith(data, ACCOUNTS.bondingCurve)) {
    return undefined;
  }
  const reader = new ByteReader(data, 8);
  const virtualTokens = reader.u64();
  const virtualQuote = reader.u64();
  const realTokens = reader.u64();
  reader.take(16); // real quote reserves, total supply
  const complete = reader.bool();
  const left = (size: number): boolean => data.length >= reader.offset + size;
  let cashback = false;
  let quote: string = SYSTEM_PROGRAM_ADDRESS;
  if (left(34)) {
    reader.take(32); // creator
    reader.bool(); // mayhem mode
    cashback = reader.bool();
  }
  if (left(32)) {
    quote = readAddress(reader);
  }
  return {
    virtualTokens,
    virtualQuote,
    realTokens,
    complete,
    cashback,
    solPaired: quote === SYSTEM_PROGRAM_ADDRESS || quote === (WSOL as string),
  };
}

export interface PumpGlobal {
  /** What a new curve has to sell, to tell how far along one is. */
  readonly initialRealTokens: bigint;
  readonly withdrawAuthority: Address;
  /** One of these takes the buyback part of each trade's fee. They change: never hardcoded. */
  readonly buybackRecipients: readonly Address[];
}

export function decodePumpGlobal(data: Uint8Array): PumpGlobal | undefined {
  if (!startsWith(data, ACCOUNTS.global)) {
    return undefined;
  }
  const reader = new ByteReader(data, 8);
  reader.take(1 + 32 + 32 + 8 + 8); // initialized, authority, fee recipient, initial virtual reserves
  const initialRealTokens = reader.u64();
  reader.take(8 + 8); // total supply, fee
  const withdrawAuthority = readAddress(reader);
  reader.take(1 + 8 + 8 + 7 * 32 + 32 + 32 + 1 + 32 + 32 + 1 + 7 * 32 + 1);
  return { initialRealTokens, withdrawAuthority, buybackRecipients: recipients(reader) };
}

/** PumpSwap's own buyback recipients. */
export function decodePumpAmmConfig(data: Uint8Array): readonly Address[] | undefined {
  if (!startsWith(data, ACCOUNTS.ammConfig)) {
    return undefined;
  }
  const reader = new ByteReader(data, 8);
  reader.take(32 + 8 + 8 + 1 + 8 * 32 + 8 + 32 + 32 + 32 + 1 + 7 * 32 + 1);
  return recipients(reader);
}

function recipients(reader: ByteReader): Address[] {
  return Array.from({ length: 8 }, () => readAddress(reader)).filter(
    (each) => each !== SYSTEM_PROGRAM_ADDRESS,
  );
}

export interface PumpPool {
  readonly baseVault: Address;
  readonly quoteVault: Address;
  /** Counts as quote in the price, without being in the vault. */
  readonly virtualQuote: bigint;
}

export function decodePumpPool(data: Uint8Array): PumpPool | undefined {
  if (!startsWith(data, ACCOUNTS.pool)) {
    return undefined;
  }
  const reader = new ByteReader(data, 8);
  reader.take(1 + 2 + 32 + 32 + 32 + 32); // bump, index, creator, base, quote and LP mints
  const baseVault = readAddress(reader);
  const quoteVault = readAddress(reader);
  reader.take(8 + 32 + 1 + 1); // LP supply, coin creator, mayhem, cashback
  const virtualQuote = data.length >= reader.offset + 16 ? BigInt.asIntN(128, reader.u128()) : 0n;
  return { baseVault, quoteVault, virtualQuote };
}

// --- Instructions ---

export interface PumpCreateInput {
  readonly mint: SolanaAddress;
  readonly user: SolanaAddress;
  readonly name: string;
  readonly symbol: string;
  readonly uri: string;
}

/** A new SOL-paired Token-2022 coin: no mayhem mode, default fees, `user` as its creator. */
export async function pumpCreate(input: PumpCreateInput): Promise<Instruction> {
  const program = PUMP_PROGRAM_ADDRESS;
  const mint = address(input.mint);
  const curve = await pumpAddresses.bondingCurve(mint);
  const solVault = await pda(MAYHEM_PROGRAM, "sol-vault");
  return instruction(
    program,
    [
      [mint, "ws"],
      await pda(program, "mint-authority"),
      [curve, "w"],
      [await ataOf(curve, mint, "token-2022"), "w"],
      await pumpAddresses.global(),
      [address(input.user), "ws"],
      SYSTEM_PROGRAM_ADDRESS,
      TOKEN_2022_PROGRAM_ADDRESS,
      ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
      [MAYHEM_PROGRAM, "w"],
      await pda(MAYHEM_PROGRAM, "global-params"),
      [solVault, "w"],
      [await pda(MAYHEM_PROGRAM, "mayhem-state", addressBytes(mint)), "w"],
      [await ataOf(solVault, mint, "token-2022"), "w"],
      await pda(program, "__event_authority"),
      program,
    ],
    bytes(
      PUMP_INSTRUCTIONS.createV2,
      borshString(input.name),
      borshString(input.symbol),
      borshString(input.uri),
      addressBytes(input.user),
      [0], // mayhem mode; the optional settings after it are left out
    ),
  );
}

export interface PumpTradeInput {
  readonly side: "buy" | "sell";
  readonly mint: SolanaAddress;
  readonly program: SolanaTokenProgram;
  readonly user: SolanaAddress;
  /** Lamports to spend, or raw tokens to sell. Fees come out of the SOL side. */
  readonly amount: bigint;
  readonly minOut: bigint;
  readonly buybackRecipient: Address;
}

function tradeData(
  input: PumpTradeInput,
  instructions: { readonly buy: readonly number[]; readonly sell: readonly number[] },
): Uint8Array {
  return bytes(instructions[input.side], u64(input.amount), u64(input.minOut));
}

/** A trade on the bonding curve. SOL moves directly, without wrapping. */
export async function pumpCurveTrade(input: PumpTradeInput): Promise<Instruction[]> {
  const program = PUMP_PROGRAM_ADDRESS;
  const mint = address(input.mint);
  const user = address(input.user);
  const curve = await pumpAddresses.bondingCurve(mint);
  const tokens = await ataOf(user, mint, input.program);
  const trade = instruction(
    program,
    [
      await pumpAddresses.global(),
      mint,
      WSOL,
      tokenProgramAddress(input.program),
      TOKEN_PROGRAM_ADDRESS,
      [curve, "w"],
      [await ataOf(curve, mint, input.program), "w"],
      [await ataOf(curve, WSOL, "token"), "w"],
      [user, "ws"],
      [tokens, "w"],
      [await ataOf(user, WSOL, "token"), "w"],
      [await pumpAddresses.accumulator(program, user), "w"],
      await pda(PUMP_FEES_PROGRAM, "fee_config", addressBytes(program)),
      [input.buybackRecipient, "w"],
      SYSTEM_PROGRAM_ADDRESS,
      await pda(program, "__event_authority"),
      program,
    ],
    tradeData(input, {
      buy: PUMP_INSTRUCTIONS.buyExactQuoteInV3,
      sell: PUMP_INSTRUCTIONS.sellV3,
    }),
  );
  return input.side === "buy" ? [await openAccount(user, mint, input.program), trade] : [trade];
}

/**
 * A trade on the coin's PumpSwap pool, which uses wrapped SOL: it is wrapped before and unwrapped
 * after, together with any the wallet already held.
 */
export async function pumpPoolTrade(
  input: PumpTradeInput & { readonly pool: PumpPool },
): Promise<Instruction[]> {
  const program = PUMP_AMM_PROGRAM_ADDRESS;
  const mint = address(input.mint);
  const user = address(input.user);
  const tokens = await ataOf(user, mint, input.program);
  const wrapped = await ataOf(user, WSOL, "token");
  const trade = instruction(
    program,
    [
      [await pumpAddresses.pool(mint), "w"],
      [user, "ws"],
      await pumpAddresses.ammConfig(),
      mint,
      WSOL,
      [tokens, "w"],
      [wrapped, "w"],
      [input.pool.baseVault, "w"],
      [input.pool.quoteVault, "w"],
      tokenProgramAddress(input.program),
      TOKEN_PROGRAM_ADDRESS,
      SYSTEM_PROGRAM_ADDRESS,
      [await pumpAddresses.accumulator(program, user), "w"],
      await pda(PUMP_FEES_PROGRAM, "fee_config", addressBytes(program)),
      [await ataOf(input.buybackRecipient, WSOL, "token"), "w"],
      await pda(program, "__event_authority"),
      program,
    ],
    tradeData(input, {
      buy: PUMP_AMM_INSTRUCTIONS.buyExactQuoteInV2,
      sell: PUMP_AMM_INSTRUCTIONS.sellV2,
    }),
  );
  return withWrappedSol(user, input.side === "buy" ? input.amount : 0n, [
    ...(input.side === "buy" ? [await openAccount(user, mint, input.program)] : []),
    trade,
  ]);
}

/**
 * Moves a complete curve to PumpSwap. Any wallet may do it, and pays the fee. The last two accounts
 * are not in the IDL: the program asks for them (measured on a fork, ADR-0023).
 */
export async function pumpGraduate(input: {
  readonly mint: SolanaAddress;
  readonly program: SolanaTokenProgram;
  readonly user: SolanaAddress;
  readonly withdrawAuthority: Address;
}): Promise<Instruction> {
  const amm = PUMP_AMM_PROGRAM_ADDRESS;
  const mint = address(input.mint);
  const curve = await pumpAddresses.bondingCurve(mint);
  const pool = await pumpAddresses.pool(mint);
  const authority = await pda(PUMP_PROGRAM_ADDRESS, "pool-authority", addressBytes(mint));
  const shares = await pda(amm, "pool_lp_mint", addressBytes(pool));
  const boostVault = await pda(amm, "boost_vault", addressBytes(pool));
  return instruction(
    PUMP_PROGRAM_ADDRESS,
    [
      await pumpAddresses.global(),
      [input.withdrawAuthority, "w"],
      mint,
      WSOL,
      [curve, "w"],
      [await ataOf(curve, mint, input.program), "w"],
      [await ataOf(curve, WSOL, "token"), "w"],
      [address(input.user), "ws"],
      SYSTEM_PROGRAM_ADDRESS,
      amm,
      [pool, "w"],
      [authority, "w"],
      [await ataOf(authority, mint, input.program), "w"],
      [await ataOf(authority, WSOL, "token"), "w"],
      await pumpAddresses.ammConfig(),
      [shares, "w"],
      [await ataOf(authority, shares, "token-2022"), "w"],
      [await ataOf(pool, mint, input.program), "w"],
      [await ataOf(pool, WSOL, "token"), "w"],
      tokenProgramAddress(input.program),
      TOKEN_PROGRAM_ADDRESS,
      TOKEN_2022_PROGRAM_ADDRESS,
      ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
      await pda(amm, "__event_authority"),
      RENT_SYSVAR,
      await pda(PUMP_PROGRAM_ADDRESS, "__event_authority"),
      PUMP_PROGRAM_ADDRESS,
      boostVault,
      [await ataOf(boostVault, WSOL, "token"), "w"],
    ],
    bytes(PUMP_INSTRUCTIONS.migrateV2),
  );
}
