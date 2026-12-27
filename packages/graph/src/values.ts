import { z } from "zod";
import { isBase58OfLength } from "./base58";
import { SOLANA_CHAIN_KEYS, type ChainFamily } from "./chains";
import { itemTypeOf, listOf, type DataPinType } from "./pin-types";

/** JSON-safe data, as stored in graph files and the run journal. */
export type Json =
  string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

/** An EVM address: 0x and 40 hex characters. */
export const AddressSchema = z
  .templateLiteral(["0x", z.string()])
  .refine((value) => /^0x[0-9a-fA-F]{40}$/.test(value), {
    error: "Expected an address: 0x followed by 40 hex characters.",
  });
export type Address = z.infer<typeof AddressSchema>;

/** A Solana address (public key or program): base58 text of 32 bytes. */
export const SolanaAddressSchema = z
  .string()
  .refine((value) => isBase58OfLength(value, 32), {
    error: "Expected a Solana address: 32 to 44 base58 characters.",
  })
  .brand<"SolanaAddress">();
export type SolanaAddress = z.infer<typeof SolanaAddressSchema>;

/**
 * Either family's address. The format tells them apart: base58 has no "0", so an EVM address can
 * never be valid base58.
 */
export const AnyAddressSchema = z.union([AddressSchema, SolanaAddressSchema], {
  error: "Expected an address: 0x and 40 hex characters (EVM), or a base58 Solana address.",
});
export type AnyAddress = z.infer<typeof AnyAddressSchema>;

/** The family an address belongs to, by its format. */
export function addressFamily(address: AnyAddress): ChainFamily {
  return address.startsWith("0x") ? "evm" : "solana";
}

/**
 * EVM values may omit `family` (every script saved before Solana did): decoding adds it. A Solana
 * value must say `family: "solana"`.
 */
function byFamily<E extends z.ZodObject, S extends z.ZodObject>(evm: E, solana: S) {
  return z.preprocess(
    (value) =>
      typeof value === "object" && value !== null && !Array.isArray(value) && !("family" in value)
        ? { ...value, family: "evm" }
        : value,
    z.discriminatedUnion("family", [evm, solana]),
  );
}

const EvmFamily = z.literal("evm").exactOptional();
const SolanaFamily = z.literal("solana");
const SolanaChainKeySchema = z.enum(SOLANA_CHAIN_KEYS);
const ChainIdSchema = z.number().int().positive();

const EvmChainRefSchema = z.object({
  family: EvmFamily,
  chainId: ChainIdSchema,
  key: z.string().min(1),
});
const SolanaChainRefSchema = z.object({ family: SolanaFamily, key: SolanaChainKeySchema });
export const ChainRefSchema = byFamily(EvmChainRefSchema, SolanaChainRefSchema);
export type EvmChainRef = z.infer<typeof EvmChainRefSchema>;
export type SolanaChainRef = z.infer<typeof SolanaChainRefSchema>;
export type ChainRef = EvmChainRef | SolanaChainRef;

export const DecimalsSchema = z.number().int().min(0).max(255);

/** The two token programs on Solana. A mint belongs to one of them. */
export const SOLANA_TOKEN_PROGRAMS = ["token", "token-2022"] as const;
export type SolanaTokenProgram = (typeof SOLANA_TOKEN_PROGRAMS)[number];

const EvmTokenRefSchema = z.object({
  family: EvmFamily,
  chainId: ChainIdSchema,
  address: z.union([z.literal("native"), AddressSchema]),
  symbol: z.string().min(1),
  decimals: DecimalsSchema,
});
/** On Solana, `address` is the token's mint (or "native" for SOL). */
const SolanaTokenRefSchema = z
  .object({
    family: SolanaFamily,
    chain: SolanaChainKeySchema,
    address: z.union([z.literal("native"), SolanaAddressSchema]),
    symbol: z.string().min(1),
    decimals: DecimalsSchema,
    /** The mint's token program. Absent for native SOL. */
    program: z.enum(SOLANA_TOKEN_PROGRAMS).optional(),
  })
  .refine((token) => (token.address === "native") === (token.program === undefined), {
    error: "A Solana token names its token program (token or token-2022), and SOL names none.",
  });
export const TokenRefSchema = byFamily(EvmTokenRefSchema, SolanaTokenRefSchema);
export type EvmTokenRef = z.infer<typeof EvmTokenRefSchema>;
export type SolanaTokenRef = z.infer<typeof SolanaTokenRefSchema>;
export type TokenRef = EvmTokenRef | SolanaTokenRef;

const EvmWalletRefSchema = z.object({
  family: EvmFamily,
  id: z.string().min(1),
  address: AddressSchema,
  label: z.string(),
});
const SolanaWalletRefSchema = z.object({
  family: SolanaFamily,
  id: z.string().min(1),
  address: SolanaAddressSchema,
  label: z.string(),
});
export const WalletRefSchema = byFamily(EvmWalletRefSchema, SolanaWalletRefSchema);
export type EvmWalletRef = z.infer<typeof EvmWalletRefSchema>;
export type SolanaWalletRef = z.infer<typeof SolanaWalletRefSchema>;
export type WalletRef = EvmWalletRef | SolanaWalletRef;

/** An exact token amount. Decoded from JSON, where `raw` is a decimal string. */
export const AmountSchema = z
  .object({
    raw: z
      .string()
      .regex(/^\d+$/, "Expected a whole number of base units.")
      .transform((raw) => BigInt(raw)),
    decimals: DecimalsSchema,
    token: TokenRefSchema,
  })
  .refine((amount) => amount.decimals === amount.token.decimals, {
    error: "The amount and its token disagree about decimals.",
  });
export type Amount = z.infer<typeof AmountSchema>;

const EvmTxHashSchema = z.object({
  family: EvmFamily,
  chainId: ChainIdSchema,
  hash: z.templateLiteral(["0x", z.string()]).refine((value) => /^0x[0-9a-fA-F]{64}$/.test(value), {
    error: "Expected a transaction hash: 0x followed by 64 hex characters.",
  }),
});
/** On Solana a transaction is named by its first signature. */
const SolanaTxHashSchema = z.object({
  family: SolanaFamily,
  chain: SolanaChainKeySchema,
  hash: z.string().refine((value) => isBase58OfLength(value, 64), {
    error: "Expected a Solana transaction signature: 64 to 88 base58 characters.",
  }),
});
export const TxHashSchema = byFamily(EvmTxHashSchema, SolanaTxHashSchema);
export type EvmTxHash = z.infer<typeof EvmTxHashSchema>;
export type SolanaTxHash = z.infer<typeof SolanaTxHashSchema>;
export type TxHash = EvmTxHash | SolanaTxHash;

/** More items than this in one list is almost certainly a mistake in the script. */
export const MAX_LIST_ITEMS = 1_000;

/** A list of one item type. Its items belong to one family, like everything wired together. */
function listSchema<S extends z.ZodType>(item: S, familyOf?: (value: z.output<S>) => ChainFamily) {
  return z
    .array(item)
    .max(MAX_LIST_ITEMS, `A list holds at most ${String(MAX_LIST_ITEMS)} items.`)
    .refine((values) => familyOf === undefined || new Set(values.map(familyOf)).size <= 1, {
      error: "A list cannot mix EVM and Solana items.",
    });
}

function familyOfRef(value: { readonly family?: ChainFamily }): ChainFamily {
  return value.family ?? "evm";
}

/** Decodes the JSON form of each data pin type into its runtime value. */
export const VALUE_SCHEMAS = {
  wallet: WalletRefSchema,
  amount: AmountSchema,
  number: z.number(),
  address: AnyAddressSchema,
  chain: ChainRefSchema,
  token: TokenRefSchema,
  boolean: z.boolean(),
  string: z.string(),
  txHash: TxHashSchema,
  "list<wallet>": listSchema(WalletRefSchema, familyOfRef),
  "list<token>": listSchema(TokenRefSchema, familyOfRef),
  "list<amount>": listSchema(AmountSchema, ({ token }) => familyOfRef(token)),
  "list<address>": listSchema(AnyAddressSchema, addressFamily),
  "list<number>": listSchema(z.number()),
  "list<string>": listSchema(z.string()),
} as const satisfies Record<DataPinType, z.ZodType>;

export type ValueOf<T extends DataPinType> = z.output<(typeof VALUE_SCHEMAS)[T]>;

/** A value together with its pin type, so it can be converted, shown and stored. */
export type TypedValue = {
  [T in DataPinType]: { readonly type: T; readonly value: ValueOf<T> };
}[DataPinType];
export interface TypedJson {
  readonly type: DataPinType;
  readonly value: Json;
}

/** Turns a runtime value into JSON (the inverse of `decodeValue`). */
export function encodeValue(typed: TypedValue): TypedJson {
  const items = listItems(typed);
  if (items !== undefined) {
    return { type: typed.type, value: items.map((item) => encodeValue(item).value) };
  }
  if (typed.type === "amount") {
    const { raw, decimals, token } = typed.value;
    return { type: "amount", value: { raw: raw.toString(), decimals, token: token as Json } };
  }
  // Decoded values are plain JSON data; an absent optional `family` is simply left out.
  return { type: typed.type, value: typed.value as Json };
}

/** The items of a list value, each with its type. Undefined for a value that is not a list. */
export function listItems(typed: TypedValue): readonly TypedValue[] | undefined {
  const item = itemTypeOf(typed.type);
  if (item === undefined || !Array.isArray(typed.value)) {
    return undefined;
  }
  // The list's type names its items' type.
  return typed.value.map((value: unknown) => ({ type: item, value }) as TypedValue);
}

export type DecodeResult =
  | { readonly ok: true; readonly typed: TypedValue }
  | { readonly ok: false; readonly message: string };

/** Parses untrusted JSON as a value of the given pin type. */
export function decodeValue(type: DataPinType, json: unknown): DecodeResult {
  const parsed = VALUE_SCHEMAS[type].safeParse(json);
  if (!parsed.success) {
    return { ok: false, message: parsed.error.issues.map((issue) => issue.message).join(" ") };
  }
  // The schema was looked up by `type`, so the pair matches by construction.
  return { ok: true, typed: { type, value: parsed.data } as TypedValue };
}

/**
 * The family a value belongs to, or `undefined` for values that have none (numbers, text,
 * booleans). Validation uses it to keep each block on one family.
 */
export function familyOfValue(typed: TypedValue): ChainFamily | undefined {
  const [first] = listItems(typed) ?? [];
  if (first !== undefined) {
    return familyOfValue(first);
  }
  switch (typed.type) {
    case "address":
      return addressFamily(typed.value);
    case "wallet":
    case "chain":
    case "token":
    case "txHash":
      return typed.value.family ?? "evm";
    case "amount":
      return typed.value.token.family ?? "evm";
    default:
      return undefined;
  }
}

/** Pin types whose values belong to a family, so a wire of that type joins two blocks' families. */
export const FAMILY_PIN_TYPES: ReadonlySet<DataPinType> = new Set([
  "wallet",
  "address",
  "chain",
  "token",
  "txHash",
  "amount",
  ...(["wallet", "address", "token", "amount"] as const).map(listOf),
]);
