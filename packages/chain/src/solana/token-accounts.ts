import type { SolanaAddress, SolanaTokenProgram } from "@hilo/graph";
import { address, type Rpc, type SolanaRpcApi } from "@solana/kit";
import { tokenProgramAddress } from "./programs";

/** One token account a wallet owns, as the chain lists it. */
export interface TokenAccount {
  readonly account: SolanaAddress;
  readonly mint: SolanaAddress;
  readonly program: SolanaTokenProgram;
  /** Its token balance, raw. */
  readonly raw: bigint;
  readonly decimals: number;
  /** The SOL it holds: its rent, which closing it gives back. */
  readonly lamports: bigint;
  readonly frozen: boolean;
}

/**
 * Every token account `owner` owns, in both token programs, empty ones included. Unlike the
 * associated account of a known mint, this finds tokens nobody told Hilo about.
 */
export async function listTokenAccounts(
  rpc: Rpc<SolanaRpcApi>,
  owner: SolanaAddress,
  timeout: () => { abortSignal: AbortSignal },
): Promise<TokenAccount[]> {
  const programs = ["token", "token-2022"] as const;
  const lists = await Promise.all(
    programs.map(async (program) => {
      const { value } = await rpc
        .getTokenAccountsByOwner(
          address(owner),
          { programId: tokenProgramAddress(program) },
          { encoding: "jsonParsed" },
        )
        .send(timeout());
      return value.map(({ pubkey, account }): TokenAccount => {
        const { mint, tokenAmount, state } = account.data.parsed.info;
        return {
          account: pubkey as string as SolanaAddress,
          mint: mint as string as SolanaAddress,
          program,
          raw: BigInt(tokenAmount.amount),
          decimals: tokenAmount.decimals,
          lamports: account.lamports,
          frozen: state === "frozen",
        };
      });
    }),
  );
  return lists.flat();
}
