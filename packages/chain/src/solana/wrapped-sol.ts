import type { SolanaTokenProgram } from "@hilo/graph";
import { address, createNoopSigner, type Address, type Instruction } from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import {
  getCloseAccountInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  getSyncNativeInstruction,
} from "@solana-program/token-2022";
import { ataOf } from "./instruction";
import { WRAPPED_SOL_MINT, tokenProgramAddress } from "./programs";

const WSOL = address(WRAPPED_SOL_MINT);

/** Opens the wallet's own token account, unless it is there already. */
export async function openAccount(
  user: Address,
  mint: Address,
  program: SolanaTokenProgram,
): Promise<Instruction> {
  return getCreateAssociatedTokenIdempotentInstruction({
    payer: createNoopSigner(user),
    ata: await ataOf(user, mint, program),
    owner: user,
    mint,
    tokenProgram: tokenProgramAddress(program),
  });
}

/**
 * A trade on an exchange that uses wrapped SOL: `lamports` are wrapped before it, and the account
 * is closed after it, which unwraps everything in it, also what the wallet already held.
 */
export async function withWrappedSol(
  user: Address,
  lamports: bigint,
  trade: readonly Instruction[],
): Promise<Instruction[]> {
  const owner = createNoopSigner(user);
  const account = await ataOf(user, WSOL, "token");
  const classic = { programAddress: TOKEN_PROGRAM_ADDRESS };
  return [
    await openAccount(user, WSOL, "token"),
    ...(lamports > 0n
      ? [
          getTransferSolInstruction({ source: owner, destination: account, amount: lamports }),
          getSyncNativeInstruction({ account }, classic),
        ]
      : []),
    ...trade,
    getCloseAccountInstruction({ account, destination: user, owner }, classic),
  ];
}
