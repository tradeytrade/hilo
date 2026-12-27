import type { SolanaAddress } from "@hilo/graph";
import { address, type Instruction } from "@solana/kit";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { describe, expect, it } from "vitest";
import { ByteReader } from "./borsh";
import { encodeIdlAccount, idlProblems, parseIdl } from "./idl/check-idl";
import ammJson from "./idl/pump-amm.json";
import { PUMP_INTERFACE as PUMP } from "./idl/pump-interface";
import { WRAPPED_SOL_MINT } from "./programs";
import {
  PUMP_AMM_PROGRAM_ADDRESS,
  decodeBondingCurve,
  decodePumpAmmConfig,
  decodePumpGlobal,
  decodePumpPool,
  pumpCreate,
  pumpCurveTrade,
  pumpGraduate,
  pumpPoolTrade,
  type PumpTradeInput,
} from "./pump";

const AMM = parseIdl(ammJson);
/** Public sample addresses (the Solana cookbook's vector). */
const MINT = "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv" as SolanaAddress;
const USER = "7QPgyQwNLqnoSwHEuK8wKy2Y3Ani6EHoZRihTuWkwxbc" as SolanaAddress;
const OTHER = address("5aE8UprEEWtpVskhxo3f8ETco2kVKiZT9SS3D5Lcg8s2");

const trade = (side: "buy" | "sell"): PumpTradeInput => ({
  side,
  mint: MINT,
  program: "token-2022",
  user: USER,
  amount: 1_000n,
  minOut: 7n,
  buybackRecipient: OTHER,
});

function dataOf(instruction: Instruction | undefined): Uint8Array {
  return Uint8Array.from(instruction?.data ?? []);
}

describe("pump.fun instructions match the published IDL", () => {
  it("create_v2, with its arguments in order", async () => {
    const created = await pumpCreate({
      mint: MINT,
      user: USER,
      name: "Héllo",
      symbol: "HI",
      uri: "ipfs://x",
    });
    expect(await idlProblems(PUMP, "create_v2", created)).toEqual([]);
    const reader = new ByteReader(dataOf(created), 8);
    const text = () => new TextDecoder().decode(reader.take(reader.u32()));
    expect([text(), text(), text()]).toEqual(["Héllo", "HI", "ipfs://x"]);
    reader.take(32);
    expect(reader.bool()).toBe(false);
    expect(reader.offset).toBe(dataOf(created).length);
  });

  it.each([
    ["buy", "buy_exact_quote_in_v3"],
    ["sell", "sell_v3"],
  ] as const)("a %s on the curve", async (side, name) => {
    const instructions = await pumpCurveTrade(trade(side));
    expect(instructions).toHaveLength(side === "buy" ? 2 : 1);
    expect(await idlProblems(PUMP, name, instructions.at(-1)!)).toEqual([]);
    const reader = new ByteReader(dataOf(instructions.at(-1)), 8);
    expect([reader.u64(), reader.u64()]).toEqual([1_000n, 7n]);
  });

  it.each([
    ["buy", "buy_exact_quote_in_v2"],
    ["sell", "sell_v2"],
  ] as const)("a %s on PumpSwap, wrapped and unwrapped", async (side, name) => {
    const pool = { baseVault: OTHER, quoteVault: OTHER, virtualQuote: 0n };
    const instructions = await pumpPoolTrade({ ...trade(side), pool });
    const swap = instructions.find((each) => each.programAddress === PUMP_AMM_PROGRAM_ADDRESS);
    expect(await idlProblems(AMM, name, swap!)).toEqual([]);
    // CloseAccount, of the original token program.
    expect(instructions.at(-1)).toMatchObject({ programAddress: TOKEN_PROGRAM_ADDRESS });
    expect([...dataOf(instructions.at(-1))]).toEqual([9]);
  });

  it("migrate_v2, with the two accounts the IDL leaves out", async () => {
    const migrate = await pumpGraduate({
      mint: MINT,
      program: "token-2022",
      user: USER,
      withdrawAuthority: OTHER,
    });
    expect(await idlProblems(PUMP, "migrate_v2", migrate)).toEqual([]);
    expect(migrate.accounts).toHaveLength(29);
  });

  it("the checker notices a wrong account", async () => {
    const [sell] = await pumpCurveTrade(trade("sell"));
    const accounts = [...(sell?.accounts ?? [])];
    accounts[5] = accounts[6]!;
    expect(await idlProblems(PUMP, "sell_v3", { ...sell!, accounts })).not.toEqual([]);
  });
});

describe("pump.fun accounts", () => {
  it("reads a curve", () => {
    const { data, values } = encodeIdlAccount(PUMP, "BondingCurve", {
      quote_mint: WRAPPED_SOL_MINT,
      is_cashback_coin: true,
      complete: true,
    });
    expect(decodeBondingCurve(data)).toEqual({
      virtualTokens: values.virtual_token_reserves,
      virtualQuote: values.virtual_quote_reserves,
      realTokens: values.real_token_reserves,
      complete: true,
      cashback: true,
      solPaired: true,
    });
    expect(decodeBondingCurve(encodeIdlAccount(PUMP, "BondingCurve").data)?.solPaired).toBe(false);
  });

  it("reads an old, shorter curve, and nothing else", () => {
    const { data } = encodeIdlAccount(PUMP, "BondingCurve", { complete: false });
    expect(decodeBondingCurve(data.slice(0, 49))).toMatchObject({
      cashback: false,
      solPaired: true,
    });
    expect(decodeBondingCurve(data.slice(1))).toBeUndefined();
  });

  it("reads the fee recipients and the size of a new curve from the program's settings", () => {
    const { data, values } = encodeIdlAccount(PUMP, "Global");
    expect(decodePumpGlobal(data)).toEqual({
      initialRealTokens: values.initial_real_token_reserves,
      withdrawAuthority: values.withdraw_authority,
      buybackRecipients: Array.from(
        { length: 8 },
        (_, i) => values[`buyback_fee_recipients.${String(i)}`],
      ),
    });
    const amm = encodeIdlAccount(AMM, "GlobalConfig");
    expect(decodePumpAmmConfig(amm.data)?.[7]).toBe(amm.values["buyback_fee_recipients.7"]);
  });

  it("reads a pool, also one whose virtual reserve is negative", () => {
    const { data, values } = encodeIdlAccount(AMM, "Pool", { virtual_quote_reserves: -5n });
    expect(decodePumpPool(data)).toEqual({
      baseVault: values.pool_base_token_account,
      quoteVault: values.pool_quote_token_account,
      virtualQuote: -5n,
    });
  });
});
