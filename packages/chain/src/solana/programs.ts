import type { Address } from "@solana/kit";
import { COMPUTE_BUDGET_PROGRAM_ADDRESS } from "@solana-program/compute-budget";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  TOKEN_2022_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import type { SolanaAddress, SolanaTokenProgram } from "@hilo/graph";

export interface KnownProgram {
  readonly name: string;
  readonly address: Address;
  /** Where the address comes from (ADR-0020: never from memory). */
  readonly source: string;
  /** Checked on startup: the account must exist and be executable. */
  readonly required: boolean;
}

/**
 * The Metaplex Token Metadata program, which holds most SPL tokens' names and symbols.
 * Source: `declare_id!` in metaplex-foundation/mpl-token-metadata,
 * programs/token-metadata/program/src/lib.rs at 7ce760f9e010cb9819ffd7dd86986a44691bd1f8.
 */
export const TOKEN_METADATA_PROGRAM_ADDRESS =
  "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s" as Address<"metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s">;

/**
 * Jupiter's swap program (v6). Source: `JUPITER_V6_PROGRAM_ID` in jup-ag/instruction-parser,
 * src/constants.ts at e6f77951377847c579112e6a16d8c17c5c092485. It exists on mainnet only, so it is
 * checked before a swap and not on startup: an empty local network has none.
 */
export const JUPITER_PROGRAM_ADDRESS =
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4" as SolanaAddress;

/**
 * The mint of wrapped SOL, which DEXes trade instead of SOL itself. Source: `declare_id!` in
 * solana-program/token, interface/src/native_mint.rs at e1400276bbc590df1aaff6470c43e37a1e40c5cd.
 */
export const WRAPPED_SOL_MINT = "So11111111111111111111111111111111111111112" as SolanaAddress;

/**
 * USDC on Solana mainnet, and so on the fork. Source: Circle's "USDC contract addresses",
 * https://developers.circle.com/stablecoins/usdc-contract-addresses (read on 2026-12-18).
 */
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" as SolanaAddress;

const FROM_CLIENT = (name: string): string =>
  `the constant exported by the official program client ${name} (Solana Program Library)`;

/**
 * Programs Hilo builds instructions for. The addresses are imported from the official program
 * clients, not typed in. Metadata is optional: without it, symbols fall back to the mint address.
 */
export const KNOWN_PROGRAMS: readonly KnownProgram[] = [
  {
    name: "System",
    address: SYSTEM_PROGRAM_ADDRESS,
    source: FROM_CLIENT("@solana-program/system"),
    required: true,
  },
  {
    name: "Compute Budget",
    address: COMPUTE_BUDGET_PROGRAM_ADDRESS,
    source: FROM_CLIENT("@solana-program/compute-budget"),
    required: true,
  },
  {
    name: "SPL Token",
    address: TOKEN_PROGRAM_ADDRESS,
    source: FROM_CLIENT("@solana-program/token"),
    required: true,
  },
  {
    name: "Token-2022",
    address: TOKEN_2022_PROGRAM_ADDRESS,
    source: FROM_CLIENT("@solana-program/token-2022"),
    required: true,
  },
  {
    name: "Associated Token Account",
    address: ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
    source: FROM_CLIENT("@solana-program/token-2022"),
    required: true,
  },
  {
    name: "Token Metadata",
    address: TOKEN_METADATA_PROGRAM_ADDRESS,
    source: "mpl-token-metadata lib.rs `declare_id!` (see TOKEN_METADATA_PROGRAM_ADDRESS)",
    required: false,
  },
];

/** The token program that owns a mint, by its address. */
export function tokenProgramOf(owner: string): SolanaTokenProgram | undefined {
  if (owner === TOKEN_PROGRAM_ADDRESS) {
    return "token";
  }
  return owner === TOKEN_2022_PROGRAM_ADDRESS ? "token-2022" : undefined;
}

export function tokenProgramAddress(program: SolanaTokenProgram): Address {
  return program === "token" ? TOKEN_PROGRAM_ADDRESS : TOKEN_2022_PROGRAM_ADDRESS;
}
