import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS as TOKEN_ACCOUNTS,
  TOKEN_2022_PROGRAM_ADDRESS as TOKEN_2022,
} from "@solana-program/token-2022";
import { getAddressEncoder, type Address } from "@solana/kit";
import { createHash } from "node:crypto";
import { parseIdl, type Idl } from "./check-idl";

/**
 * The parts of pump.fun's interface that Hilo uses, written for Hilo's tests: which accounts each
 * instruction takes, how their addresses are derived, and how its data is laid out. It is kept apart
 * from `pump.ts` on purpose, so each checks the other.
 *
 * `pump-interface.int.test.ts` downloads the official description and checks that this one agrees.
 */
const PUMP = "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P" as Address;
const PUMP_AMM = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA" as Address;
const FEES = "pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ" as Address;
const MAYHEM = "MAyhSmzXzV1pTf7LsNkrNwkWKTo4ougAJ1PPg47MD4e" as Address;
const SYSTEM = "11111111111111111111111111111111" as Address;
const RENT = "SysvarRent111111111111111111111111111111111" as Address;

type Account = Idl["instructions"][number]["accounts"][number];
type Seed = NonNullable<Account["pda"]>["seeds"][number];
type Fields = Idl["types"][number]["type"]["fields"];

const fixed = (value: Iterable<number>): Seed => ({ kind: "const", value: [...value] });
const word = (text: string): Seed => fixed(new TextEncoder().encode(text));
const key = (address: Address): Seed => fixed(getAddressEncoder().encode(address));
/** The address of another account of the same instruction. */
const of = (path: string): Seed => ({ kind: "account", path });

/** How an account's address is known: a constant, or derived from seeds (by `program`, if not pump). */
type Where = Pick<Account, "address" | "pda">;
const at = (address: Address): Where => ({ address });
const from = (seeds: Seed[], program?: Seed): Where => ({
  pda: { seeds, ...(program === undefined ? {} : { program }) },
});
const tokenAccount = (
  owner: string,
  program: string,
  mint: string,
  by: Seed = key(TOKEN_ACCOUNTS),
): Where => from([of(owner), of(program), of(mint)], by);

const account =
  (writable: boolean, signer: boolean) =>
  (name: string, where: Where = {}): Account => ({
    name,
    writable,
    signer,
    optional: false,
    ...where,
  });
const reads = account(false, false);
const writes = account(true, false);
const signs = account(true, true);

const hash = (text: string): number[] => [
  ...createHash("sha256").update(text).digest().subarray(0, 8),
];
/** Anchor's rule: an instruction starts with a hash of its name. */
const instruction = (name: string, accounts: Account[], args: Fields) => ({
  name,
  discriminator: hash(`global:${name}`),
  accounts,
  args,
});

const field = (type: Fields[number]["type"], ...names: string[]): Fields =>
  names.map((name) => ({ name, type }));
const defined = (name: string) => ({ defined: { name } });

const GLOBAL = reads("global", from([word("global")]));
const EVENTS = reads("event_authority", from([word("__event_authority")]));
const curveOf = (mint: string): Account =>
  writes("bonding_curve", from([word("bonding-curve"), of(mint)]));
const COIN_PAIR = [reads("base_mint"), reads("quote_mint")];
const PAIR_PROGRAMS = [reads("base_token_program"), reads("quote_token_program")];
const curveTokens = (side: "base" | "quote", by?: Seed): Account =>
  writes(
    `associated_${side}_bonding_curve`,
    tokenAccount("bonding_curve", `${side}_token_program`, `${side}_mint`, by),
  );

/** Buying and selling on the curve take the same accounts. */
const TRADE = [
  GLOBAL,
  ...COIN_PAIR,
  ...PAIR_PROGRAMS,
  curveOf("base_mint"),
  curveTokens("base"),
  curveTokens("quote"),
  signs("user"),
  writes("associated_base_user"),
  writes("associated_quote_user"),
  writes("user_volume_accumulator", from([word("user_volume_accumulator"), of("user")])),
  reads("fee_config", from([word("fee_config"), key(PUMP)], key(FEES))),
  writes("buyback_fee_recipient"),
  reads("system_program", at(SYSTEM)),
  EVENTS,
  reads("program", at(PUMP)),
];

const AMM = of("pump_amm");
const TOKENS = of("associated_token_program");
const heldBy = (owner: string, side: "base" | "quote"): Where =>
  tokenAccount(owner, `${side}_token_program`, `${side}_mint`, TOKENS);

export const PUMP_INTERFACE: Idl = parseIdl({
  address: PUMP,
  instructions: [
    instruction("buy_exact_quote_in_v3", TRADE, [
      ...field("u64", "spendable_quote_in", "min_tokens_out"),
      ...field(defined("OptionBool"), "partial_fill"),
    ]),
    instruction("sell_v3", TRADE, field("u64", "amount", "min_sol_output")),
    instruction(
      "create_v2",
      [
        signs("mint"),
        reads("mint_authority", from([word("mint-authority")])),
        curveOf("mint"),
        writes("associated_bonding_curve", tokenAccount("bonding_curve", "token_program", "mint")),
        GLOBAL,
        signs("user"),
        reads("system_program", at(SYSTEM)),
        reads("token_program", at(TOKEN_2022)),
        reads("associated_token_program", at(TOKEN_ACCOUNTS)),
        writes("mayhem_program_id", at(MAYHEM)),
        reads("global_params", from([word("global-params")], key(MAYHEM))),
        writes("sol_vault", from([word("sol-vault")], key(MAYHEM))),
        writes("mayhem_state", from([word("mayhem-state"), of("mint")], key(MAYHEM))),
        writes("mayhem_token_vault"),
        EVENTS,
        reads("program"),
      ],
      [
        ...field("string", "name", "symbol", "uri"),
        ...field("pubkey", "creator"),
        ...field("bool", "is_mayhem_mode"),
        ...field(defined("OptionBool"), "is_cashback_enabled"),
        ...field(defined("OptionU64"), "creator_fee_bps"),
        ...field(defined("OptionBool"), "is_holder_reward"),
      ],
    ),
    instruction(
      "migrate_v2",
      [
        GLOBAL,
        writes("withdraw_authority"),
        ...COIN_PAIR,
        curveOf("base_mint"),
        curveTokens("base"),
        curveTokens("quote", TOKENS),
        signs("user"),
        reads("system_program", at(SYSTEM)),
        reads("pump_amm", at(PUMP_AMM)),
        // A pool's number comes first in its seeds: 0, in two bytes.
        writes(
          "pool",
          from(
            [word("pool"), fixed([0, 0]), of("pool_authority"), of("base_mint"), of("quote_mint")],
            AMM,
          ),
        ),
        writes("pool_authority", from([word("pool-authority"), of("base_mint")])),
        writes("pool_authority_mint_account", heldBy("pool_authority", "base")),
        writes("pool_authority_quote_account", heldBy("pool_authority", "quote")),
        reads("amm_global_config", from([word("global_config")], AMM)),
        writes("lp_mint", from([word("pool_lp_mint"), of("pool")], AMM)),
        writes(
          "user_pool_token_account",
          tokenAccount("pool_authority", "token_2022_program", "lp_mint", TOKENS),
        ),
        writes("pool_base_token_account", heldBy("pool", "base")),
        writes("pool_quote_token_account", heldBy("pool", "quote")),
        ...PAIR_PROGRAMS,
        reads("token_2022_program", at(TOKEN_2022)),
        reads("associated_token_program", at(TOKEN_ACCOUNTS)),
        reads("pump_amm_event_authority"),
        reads("rent", at(RENT)),
        EVENTS,
        reads("program"),
      ],
      [],
    ),
  ],
  accounts: ["BondingCurve", "Global"].map((name) => ({
    name,
    discriminator: hash(`account:${name}`),
  })),
  types: [
    {
      name: "BondingCurve",
      type: {
        fields: [
          ...field("u64", "virtual_token_reserves", "virtual_quote_reserves"),
          ...field("u64", "real_token_reserves", "real_quote_reserves", "token_total_supply"),
          ...field("bool", "complete"),
          ...field("pubkey", "creator"),
          ...field("bool", "is_mayhem_mode", "is_cashback_coin"),
          ...field("pubkey", "quote_mint"),
          ...field("u64", "creator_fee_bps"),
          ...field("bool", "can_edit_creator_fee", "is_holder_reward"),
          ...field("u64", "creator_fee", "protocol_fees"),
          ...field("u8", "depth"),
          ...field("u64", "initial_virtual_quote_reserves", "post_complete_base_out"),
          ...field("u64", "post_complete_quote_in", "created_at_slot"),
          ...field("pubkey", "tax_exempt_creator"),
        ],
      },
    },
    {
      name: "Global",
      type: {
        fields: [
          ...field("bool", "initialized"),
          ...field("pubkey", "authority", "fee_recipient"),
          ...field("u64", "initial_virtual_token_reserves", "initial_virtual_sol_reserves"),
          ...field("u64", "initial_real_token_reserves", "token_total_supply", "fee_basis_points"),
          ...field("pubkey", "withdraw_authority"),
          ...field("bool", "enable_migrate"),
          ...field("u64", "pool_migration_fee", "creator_fee_basis_points"),
          ...field({ array: ["pubkey", 7] }, "fee_recipients"),
          ...field("pubkey", "set_creator_authority", "admin_set_creator_authority"),
          ...field("bool", "create_v2_enabled"),
          ...field("pubkey", "whitelist_pda", "reserved_fee_recipient"),
          ...field("bool", "mayhem_mode_enabled"),
          ...field({ array: ["pubkey", 7] }, "reserved_fee_recipients"),
          ...field("bool", "is_cashback_enabled"),
          ...field({ array: ["pubkey", 8] }, "buyback_fee_recipients"),
          ...field("u64", "buyback_basis_points", "initial_virtual_quote_reserves"),
          ...field({ array: ["pubkey", 1] }, "whitelisted_quote_mints"),
          ...field("bool", "creator_fee_configurable"),
          ...field("u64", "max_configurable_creator_fee_bps"),
          ...field("pubkey", "holder_reward_claim_authority"),
          ...field("bool", "is_holder_reward_enabled"),
          ...field("u8", "max_curve_depth"),
          ...field("u64", "min_configurable_creator_fee_bps", "block0_tax_bps"),
        ],
      },
    },
  ],
});
