import {
  AccountRole,
  address,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token-2022";
import type { SolanaTokenProgram } from "@hilo/graph";
import { type ByteReader } from "./borsh";
import { tokenProgramAddress } from "./programs";

/** Helpers for the programs whose instructions Hilo encodes by hand (ADR-0023 §2). */

type Seed = string | Uint8Array;

export function addressBytes(value: string): Uint8Array {
  return Uint8Array.from(getAddressEncoder().encode(address(value)));
}

export function readAddress(reader: ByteReader): Address {
  return getAddressDecoder().decode(reader.take(32));
}

export async function pda(program: Address, ...seeds: Seed[]): Promise<Address> {
  const [found] = await getProgramDerivedAddress({ programAddress: program, seeds });
  return found;
}

/** The associated token account of any owner, programs included. */
export async function ataOf(
  owner: Address,
  mint: Address,
  program: SolanaTokenProgram,
): Promise<Address> {
  const [found] = await findAssociatedTokenPda({
    owner,
    mint,
    tokenProgram: tokenProgramAddress(program),
  });
  return found;
}

/** An account in an instruction: read (the default), `w`ritten, `s`igning, or both. */
export type Meta = Address | readonly [Address, "w" | "s" | "ws"];

const ROLES = {
  w: AccountRole.WRITABLE,
  s: AccountRole.READONLY_SIGNER,
  ws: AccountRole.WRITABLE_SIGNER,
} as const;

export function instruction(
  programAddress: Address,
  accounts: readonly Meta[],
  data: Uint8Array,
): Instruction {
  return {
    programAddress,
    accounts: accounts.map((meta) =>
      typeof meta === "string"
        ? { address: meta, role: AccountRole.READONLY }
        : { address: meta[0], role: ROLES[meta[1]] },
    ),
    data,
  };
}

/** Whether the data starts with an Anchor discriminator. */
export function startsWith(data: ArrayLike<number>, start: readonly number[]): boolean {
  return start.every((byte, i) => data[i] === byte);
}
