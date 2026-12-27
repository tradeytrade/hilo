import type { SolanaAddress } from "@hilo/graph";
import type { Instruction } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  DBC_PROGRAM_ADDRESS,
  dbcCreatePreset,
  dbcCreateToken,
  dbcGraduate,
  dbcPresetCurve,
  dbcTrade,
  decodeDbcConfig,
  decodeDbcPool,
  type DbcConfig,
} from "./dbc";
import dbcJson from "./idl/dbc.json";
import { decodeIdlArgs, encodeIdlAccount, idlProblems, parseIdl } from "./idl/check-idl";
import { WRAPPED_SOL_MINT } from "./programs";

const DBC = parseIdl(dbcJson);
/** Public sample addresses (the Solana cookbook's vector). */
const MINT = "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv" as SolanaAddress;
const USER = "7QPgyQwNLqnoSwHEuK8wKy2Y3Ani6EHoZRihTuWkwxbc" as SolanaAddress;
const CONFIG = "5aE8UprEEWtpVskhxo3f8ETco2kVKiZT9SS3D5Lcg8s2" as SolanaAddress;
const THRESHOLD = 85_000_000_000n;

const args = (name: string, { data }: Instruction) =>
  decodeIdlArgs(DBC, name, Uint8Array.from(data ?? []));

describe("Meteora DBC instructions match the published IDL", () => {
  it("create_config: every setting lands in its field", async () => {
    const created = await dbcCreatePreset({ config: CONFIG, user: USER, threshold: THRESHOLD });
    expect(await idlProblems(DBC, "create_config", created)).toEqual([]);
    const { values, left } = args("create_config", created);
    expect(left).toBe(0);
    const field = (name: string) => values[`config_parameters.${name}`];
    expect({
      fee: field("pool_fees.base_fee.cliff_fee_numerator"),
      to: field("migration_option"),
      type: field("token_type"),
      decimals: field("token_decimal"),
      locked: field("partner_permanent_locked_liquidity_percentage"),
      threshold: field("migration_quote_threshold"),
      feeOption: field("migration_fee_option"),
      supply: field("token_supply.pre_migration_token_supply"),
      authority: field("token_update_authority"),
      poolFee: field("migrated_pool_fee.pool_fee_bps"),
    }).toEqual({
      fee: 10_000_000n,
      to: 1n,
      type: 1n,
      decimals: 6n,
      locked: 100n,
      threshold: THRESHOLD,
      feeOption: 6n,
      supply: 10n ** 15n,
      authority: 1n,
      poolFee: 100n,
    });
    const { start, points } = dbcPresetCurve(THRESHOLD);
    expect(field("sqrt_start_price")).toBe(start);
    expect(field("curve.1.liquidity")).toBe(points[1]?.liquidity);
    expect(field("curve.2.liquidity")).toBeUndefined();
  });

  it("creating a token", async () => {
    const created = await dbcCreateToken({
      config: CONFIG,
      mint: MINT,
      user: USER,
      name: "Héllo",
      symbol: "HI",
      uri: "ipfs://x",
    });
    const name = "initialize_virtual_pool_with_token2022";
    expect(await idlProblems(DBC, name, created)).toEqual([]);
    expect(args(name, created)).toEqual({
      values: { "params.name": "Héllo", "params.symbol": "HI", "params.uri": "ipfs://x" },
      left: 0,
    });
  });

  it("a buy that may be partly filled, and an exact sale", async () => {
    const trade = { config: CONFIG, mint: MINT, user: USER, amount: 1_000n, minOut: 7n };
    for (const side of ["buy", "sell"] as const) {
      const instructions = await dbcTrade({ ...trade, side });
      const swap = instructions.find((each) => each.programAddress === DBC_PROGRAM_ADDRESS);
      expect(await idlProblems(DBC, "swap2", swap!)).toEqual([]);
      expect(args("swap2", swap!)).toEqual({
        values: {
          "params.amount_0": 1_000n,
          "params.amount_1": 7n,
          "params.swap_mode": side === "buy" ? 1n : 0n,
        },
        left: 0,
      });
    }
  });

  it("graduating with one position, and the settings account the IDL leaves out", async () => {
    const config = { feeOption: 6 } as DbcConfig;
    const migrate = await dbcGraduate({
      configAddress: CONFIG,
      config,
      mint: MINT,
      user: USER,
      position: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" as SolanaAddress,
    });
    expect(await idlProblems(DBC, "migration_damm_v2", migrate)).toEqual([]);
    expect(migrate.accounts).toHaveLength(26);
  });
});

describe("Meteora DBC accounts", () => {
  it("reads a configuration", () => {
    const { data, values } = encodeIdlAccount(DBC, "PoolConfig", {
      quote_mint: WRAPPED_SOL_MINT,
      token_type: 1n,
      migration_option: 1n,
      partner_liquidity_percentage: 0n,
      partner_permanent_locked_liquidity_percentage: 100n,
      creator_liquidity_percentage: 0n,
      creator_permanent_locked_liquidity_percentage: 0n,
    });
    expect(decodeDbcConfig(data)).toEqual({
      solPaired: true,
      feeClaimer: values.fee_claimer,
      token2022: true,
      toDammV2: true,
      decimals: Number(values.token_decimal),
      feeNumerator: values["pool_fees.base_fee.cliff_fee_numerator"],
      threshold: values.migration_quote_threshold,
      supply: values.pre_migration_token_supply,
      feeOption: Number(values.migration_fee_option),
      onePosition: true,
    });
    expect(decodeDbcConfig(encodeIdlAccount(DBC, "PoolConfig").data)?.onePosition).toBe(false);
    expect(decodeDbcConfig(data.slice(1))).toBeUndefined();
  });

  it("reads a pool", () => {
    const { data, values } = encodeIdlAccount(DBC, "VirtualPool", {
      "pool_state.is_migrated": 0n,
      "pool_state.migration_progress": 2n,
    });
    expect(decodeDbcPool(data)).toEqual({
      config: values["pool_state.config"],
      mint: values["pool_state.base_mint"],
      raised: values["pool_state.quote_reserve"],
      sqrtPrice: values["pool_state.sqrt_price"],
      graduated: false,
      complete: true,
    });
  });

  it("the preset's curve ends where the pool starts, for any threshold", () => {
    for (const threshold of [1_000_000_000n, THRESHOLD, 100_000_000_000_000n]) {
      const { start, points } = dbcPresetCurve(threshold);
      const end = points[0]!.sqrtPrice;
      // Tokens sold by the first segment: L x (1/start - 1/end), about 75 % of the supply.
      const sold = (points[0]!.liquidity * (end - start)) / (start * end);
      expect(Number((sold * 10_000n) / 10n ** 15n) / 100).toBeCloseTo(75, 0);
      expect(start).toBeLessThan(end);
    }
  });
});
