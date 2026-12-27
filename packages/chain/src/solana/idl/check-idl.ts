import {
  AccountRole,
  address,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Instruction,
} from "@solana/kit";
import { z } from "zod";
import { ByteReader, bytes } from "../borsh";

/**
 * Checks hand-written encodings against a program's published IDL (test-only). The fixtures beside
 * this file are cut down to what Hilo uses; each names where it comes from.
 */

const Seed = z.union([
  z.object({ kind: z.literal("const"), value: z.array(z.number()) }),
  z.object({ kind: z.enum(["account", "arg"]), path: z.string() }),
]);
const Account = z.object({
  name: z.string(),
  writable: z.boolean().default(false),
  signer: z.boolean().default(false),
  optional: z.boolean().default(false),
  address: z.string().optional(),
  pda: z.object({ seeds: z.array(Seed), program: Seed.optional() }).optional(),
});
type FieldType =
  | string
  | { option: FieldType }
  | { vec: FieldType }
  | { array: [FieldType, number] }
  | { defined: { name: string } };
const FieldType: z.ZodType<FieldType> = z.lazy(() =>
  z.union([
    z.string(),
    z.object({ option: FieldType }),
    z.object({ vec: FieldType }),
    z.object({ array: z.tuple([FieldType, z.number()]) }),
    z.object({ defined: z.object({ name: z.string() }) }),
  ]),
);
const Field = z.object({ name: z.string(), type: FieldType });
const IdlSchema = z.object({
  address: z.string(),
  instructions: z.array(
    z.object({
      name: z.string(),
      discriminator: z.array(z.number()),
      accounts: z.array(Account),
      args: z.array(Field),
    }),
  ),
  accounts: z.array(z.object({ name: z.string(), discriminator: z.array(z.number()) })),
  types: z.array(
    z.object({ name: z.string(), type: z.object({ fields: z.array(Field).default([]) }) }),
  ),
});
export type Idl = z.infer<typeof IdlSchema>;

export function parseIdl(json: unknown): Idl {
  return IdlSchema.parse(json);
}

const ROLE: Readonly<Record<number, string>> = {
  [AccountRole.READONLY]: "",
  [AccountRole.WRITABLE]: "w",
  [AccountRole.READONLY_SIGNER]: "s",
  [AccountRole.WRITABLE_SIGNER]: "ws",
};

const SIZES: Readonly<Record<string, number>> = {
  bool: 1,
  u8: 1,
  u16: 2,
  u32: 4,
  u64: 8,
  u128: 16,
  i128: 16,
};

/**
 * Reads an instruction's data as its program would: every argument by path, and how many bytes are
 * left over (0 when the encoding has exactly the program's shape).
 */
export function decodeIdlArgs(
  idl: Idl,
  name: string,
  data: Uint8Array,
): { readonly values: Readonly<Record<string, bigint | string>>; readonly left: number } {
  const spec = named(idl.instructions, name);
  const reader = new ByteReader(data, spec.discriminator.length);
  const values: Record<string, bigint | string> = {};
  const read = (path: string, type: FieldType): void => {
    if (typeof type === "string") {
      const size = SIZES[type];
      values[path] =
        type === "string"
          ? new TextDecoder().decode(reader.take(reader.u32()))
          : type === "pubkey"
            ? getAddressDecoder().decode(reader.take(32))
            : reader.take(size ?? 0).reduceRight((total, byte) => total * 256n + BigInt(byte), 0n);
      return;
    }
    if ("defined" in type) {
      for (const field of named(idl.types, type.defined.name).type.fields) {
        read(`${path}.${field.name}`, field.type);
      }
      return;
    }
    const [item, count] =
      "option" in type
        ? [type.option, reader.u8()]
        : "vec" in type
          ? [type.vec, reader.u32()]
          : type.array;
    for (let i = 0; i < count; i += 1) {
      read("option" in type ? path : `${path}.${String(i)}`, item);
    }
  };
  for (const arg of spec.args) {
    read(arg.name, arg.type);
  }
  return { values, left: data.length - reader.offset };
}

function named<T extends { readonly name: string }>(list: readonly T[], name: string): T {
  const found = list.find((each) => each.name === name);
  if (found === undefined) {
    throw new Error(`The IDL has no ${name}.`);
  }
  return found;
}

/** Every way an instruction differs from its IDL entry. Empty when it matches. */
export async function idlProblems(idl: Idl, name: string, built: Instruction): Promise<string[]> {
  const spec = named(idl.instructions, name);
  const accounts = built.accounts ?? [];
  const problems: string[] = [];
  const at = (path: string): string | undefined => {
    const index = spec.accounts.findIndex((account) => account.name === path);
    return accounts[index]?.address;
  };
  if (built.programAddress !== idl.address) {
    problems.push(`program is ${built.programAddress}`);
  }
  if (!spec.discriminator.every((byte, i) => built.data?.[i] === byte)) {
    problems.push("wrong discriminator");
  }
  if (accounts.length < spec.accounts.length) {
    problems.push(`${String(accounts.length)} accounts, not ${String(spec.accounts.length)}`);
  }
  for (const [i, account] of spec.accounts.entries()) {
    const meta = accounts[i];
    if (meta === undefined) {
      continue;
    }
    const left = account.optional && meta.address === idl.address;
    const role = `${account.writable ? "w" : ""}${account.signer ? "s" : ""}`;
    if (!left && ROLE[meta.role] !== role) {
      problems.push(`${account.name} is "${ROLE[meta.role] ?? "?"}", not "${role}"`);
    }
    if (account.address !== undefined && meta.address !== account.address) {
      problems.push(`${account.name} is ${meta.address}, not ${account.address}`);
    }
    const derived = await derive(idl, account.pda, at);
    if (!left && derived !== undefined && derived !== meta.address) {
      problems.push(`${account.name} is ${meta.address}, not the derived ${derived}`);
    }
  }
  return problems;
}

/** The address an account's seeds give, when they only use other accounts. */
async function derive(
  idl: Idl,
  pda: z.infer<typeof Account>["pda"],
  at: (path: string) => string | undefined,
): Promise<string | undefined> {
  if (pda === undefined) {
    return undefined;
  }
  const value = (seed: z.infer<typeof Seed>): Uint8Array | undefined => {
    if (seed.kind === "const") {
      return Uint8Array.from(seed.value);
    }
    const account = at(seed.path);
    return account === undefined
      ? undefined
      : Uint8Array.from(getAddressEncoder().encode(address(account)));
  };
  const seeds = pda.seeds.map(value).filter((seed) => seed !== undefined);
  const program = pda.program === undefined ? undefined : value(pda.program);
  if (seeds.length !== pda.seeds.length || (pda.program !== undefined && program === undefined)) {
    return undefined;
  }
  const [found] = await getProgramDerivedAddress({
    programAddress:
      program === undefined ? address(idl.address) : getAddressDecoder().decode(program),
    seeds,
  });
  return found;
}

/**
 * An account as its program stores it: each field gets its own value, or the one given. Returns the
 * bytes and every value by field name (a list's values under `name.0`, `name.1`…).
 */
export function encodeIdlAccount(
  idl: Idl,
  name: string,
  given: Readonly<Record<string, bigint | boolean | string>> = {},
): {
  readonly data: Uint8Array;
  readonly values: Readonly<Record<string, bigint | boolean | string>>;
} {
  const values: Record<string, bigint | boolean | string> = {};
  const parts: Uint8Array[] = [];
  let next = 1;
  const push = (path: string, type: FieldType): void => {
    if (typeof type === "object") {
      if ("defined" in type) {
        for (const field of named(idl.types, type.defined.name).type.fields) {
          push(`${path}.${field.name}`, field.type);
        }
        return;
      }
      if (!("array" in type)) {
        throw new Error(`No fixed size in ${path}.`);
      }
      for (let i = 0; i < type.array[1]; i += 1) {
        push(`${path}.${String(i)}`, type.array[0]);
      }
      return;
    }
    const seed = next;
    next += 1;
    if (type === "pubkey") {
      const key = given[path] ?? getAddressDecoder().decode(new Uint8Array(32).fill(seed));
      values[path] = key;
      parts.push(Uint8Array.from(getAddressEncoder().encode(address(String(key)))));
      return;
    }
    const size = SIZES[type];
    if (size === undefined) {
      throw new Error(`Unknown type ${type}.`);
    }
    const value = given[path] ?? (type === "bool" ? seed % 2 === 0 : BigInt(seed));
    values[path] = value;
    const bits = BigInt.asUintN(size * 8, BigInt(value));
    parts.push(
      Uint8Array.from({ length: size }, (_, i) => Number((bits >> BigInt(8 * i)) & 0xffn)),
    );
  };
  for (const field of named(idl.types, name).type.fields) {
    push(field.name, field.type);
  }
  return { data: bytes(named(idl.accounts, name).discriminator, ...parts), values };
}
