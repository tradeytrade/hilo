import {
  DBC_INSTRUCTIONS,
  DBC_PROGRAM_ADDRESS,
  PUMP_INSTRUCTIONS,
  PUMP_PROGRAM_ADDRESS,
} from "@hilo/chain";
import type { SolanaChainKey } from "@hilo/graph";
import {
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  type Address,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { createHash } from "node:crypto";

/** The all-zero hash, in base58: what replaces the blockhash in an approval's digest. */
const BLANK_BLOCKHASH = "11111111111111111111111111111111";

export interface InspectedMessage {
  /** The account that pays the fee and signs: the first static account. */
  readonly feePayer: Address;
  readonly blockhash: string;
  /**
   * Every account that must sign, the fee payer first. Besides its own wallet, Hilo signs only for
   * the account a transaction creates (ADR-0023 §3).
   */
  readonly signers: readonly Address[];
  /** The accounts its instructions create with a signature of their own: see `CREATIONS`. */
  readonly created: readonly Address[];
}

/**
 * The instructions that open an account which must sign for itself: the program, how the data
 * starts, and which of the instruction's accounts is the new one. Nothing else may need a second
 * signature.
 */
const CREATIONS: readonly {
  readonly program: string;
  readonly starts: readonly number[];
  readonly account: number;
}[] = [
  // System program: CreateAccount (instruction 0, as a little-endian u32).
  { program: SYSTEM_PROGRAM_ADDRESS, starts: [0, 0, 0, 0], account: 1 },
  // pump.fun: create_v2, whose first account is the new mint.
  { program: PUMP_PROGRAM_ADDRESS, starts: PUMP_INSTRUCTIONS.createV2, account: 0 },
  // Meteora DBC: a configuration, a new token's mint, and the NFT of a graduated token's liquidity.
  { program: DBC_PROGRAM_ADDRESS, starts: DBC_INSTRUCTIONS.createConfig, account: 0 },
  { program: DBC_PROGRAM_ADDRESS, starts: DBC_INSTRUCTIONS.createPool, account: 3 },
  { program: DBC_PROGRAM_ADDRESS, starts: DBC_INSTRUCTIONS.graduate, account: 5 },
];

/**
 * Reads a compiled message and refuses anything but what Hilo builds: a version 0 message with a
 * blockhash. Throws a readable error otherwise.
 */
export function inspectMessage(messageBytes: Uint8Array): InspectedMessage {
  let message;
  try {
    message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  } catch {
    throw new Error("Refusing to sign: this is not a Solana transaction message.");
  }
  if (message.version !== 0) {
    throw new Error("Refusing to sign: Hilo signs version 0 Solana messages only.");
  }
  const feePayer = message.staticAccounts[0];
  if (feePayer === undefined) {
    throw new Error("Refusing to sign: the message has no fee payer.");
  }
  const { staticAccounts } = message;
  return {
    feePayer,
    blockhash: message.lifetimeToken,
    signers: staticAccounts.slice(0, message.header.numSignerAccounts),
    created: message.instructions.flatMap(({ programAddressIndex, accountIndices, data }) => {
      const creation = CREATIONS.find(
        ({ program, starts }) =>
          staticAccounts[programAddressIndex] === program &&
          starts.every((byte, i) => data?.[i] === byte),
      );
      const index = creation && accountIndices?.[creation.account];
      const account = index === undefined ? undefined : staticAccounts[index];
      return account === undefined ? [] : [account];
    }),
  };
}

/**
 * What a Solana confirmation binds (ADR-0022 §4): SHA-256 of the network and the compiled message
 * with its blockhash blanked. Fee payer, instructions, accounts, lookup tables and the compute
 * budget are all covered; only the blockhash, which expires while a dialog is open, is not. The
 * pipeline computes it for the dialog, and the keystore again from the bytes it signs.
 */
export function solanaApprovalDigest(chainKey: SolanaChainKey, messageBytes: Uint8Array): string {
  inspectMessage(messageBytes);
  const message = getCompiledTransactionMessageDecoder().decode(messageBytes);
  const blanked = getCompiledTransactionMessageEncoder().encode({
    ...message,
    lifetimeToken: BLANK_BLOCKHASH,
  });
  return createHash("sha256")
    .update(`solana|${chainKey}|`)
    .update(Uint8Array.from(blanked))
    .digest("hex");
}
