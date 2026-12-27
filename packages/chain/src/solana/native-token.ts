import type { SolanaAddress, SolanaTokenProgram } from "@hilo/graph";
import {
  AccountRole,
  address,
  createNoopSigner,
  none,
  some,
  type Address,
  type Instruction,
} from "@solana/kit";
import { SYSTEM_PROGRAM_ADDRESS, getCreateAccountInstruction } from "@solana-program/system";
import {
  AuthorityType,
  extension,
  findAssociatedTokenPda,
  getCreateAssociatedTokenIdempotentInstruction,
  getInitializeMetadataPointerInstruction,
  getInitializeMint2Instruction,
  getInitializeTokenMetadataInstruction,
  getMintSize,
  getMintToCheckedInstruction,
  getSetAuthorityInstruction,
  getUpdateTokenMetadataUpdateAuthorityInstruction,
} from "@solana-program/token-2022";
import { borshString, bytes, u16 } from "./borsh";
import { TOKEN_METADATA_PROGRAM_ADDRESS, tokenProgramAddress } from "./programs";
import { metadataAddress } from "./token-metadata";

/** Powers someone can hold over a token, until they are given up for good. */
export type TokenAuthorityKind = "mint" | "freeze" | "metadata";

export interface NativeTokenInput {
  readonly program: SolanaTokenProgram;
  /** The new mint. It signs its own creation. */
  readonly mint: SolanaAddress;
  /** Pays, holds every authority that is kept, and receives the supply. */
  readonly owner: SolanaAddress;
  readonly name: string;
  readonly symbol: string;
  readonly uri: string;
  readonly decimals: number;
  readonly supply: bigint;
  /** Authorities the token is created without, or gives up in the same transaction. */
  readonly revoke: readonly TokenAuthorityKind[];
  /** Lamports an account of that many bytes must hold. */
  readonly rent: (bytes: number) => Promise<bigint>;
}

export interface NativeTokenPlan {
  readonly instructions: readonly Instruction[];
  /** Deposits for the mint, its metadata and the owner's token account. */
  readonly rent: bigint;
  /** What Metaplex keeps for creating a metadata account (classic tokens only). */
  readonly metaplexFee: bigint;
}

/**
 * Metaplex's creation fee, a flat 0.01 SOL. Source: mpl-token-metadata, state/fee.rs at 99fe7d181c
 * ("Sync main with the deployed mainnet program"), and the fee measured on a fork on 2026-12-19. If
 * it ever rises, the simulation takes more than declared and the creation is refused.
 */
const METAPLEX_FEE = 10_000_000n;
/** `MAX_METADATA_LEN` in mpl-token-metadata, state/metadata.rs at 7ce760f9e0. */
const METAPLEX_ACCOUNT_BYTES = 607;

/**
 * Everything that makes a token, in one transaction: it exists completely or not at all. The
 * supply is minted before the mint authority is given up.
 */
export async function planNativeToken(input: NativeTokenInput): Promise<NativeTokenPlan> {
  const mint = address(input.mint);
  const owner = createNoopSigner(address(input.owner));
  const programAddress = tokenProgramAddress(input.program);
  const modern = input.program === "token-2022";
  const gives = (kind: TokenAuthorityKind): boolean => input.revoke.includes(kind);

  // The pointer never changes: the metadata lives in the mint itself.
  const pointer = extension("MetadataPointer", {
    authority: none(),
    metadataAddress: some(mint),
  });
  const metadata = extension("TokenMetadata", {
    updateAuthority: some(owner.address),
    mint,
    name: input.name,
    symbol: input.symbol,
    uri: input.uri,
    additionalMetadata: new Map(),
  });
  // The metadata is added after the mint exists, which then grows: its rent is paid up front.
  const space = modern ? getMintSize([pointer]) : getMintSize();
  const mintRent = await input.rent(modern ? getMintSize([pointer, metadata]) : space);
  const instructions: Instruction[] = [
    getCreateAccountInstruction({
      payer: owner,
      newAccount: createNoopSigner(mint),
      lamports: mintRent,
      space,
      programAddress,
    }),
  ];
  if (modern) {
    instructions.push(
      getInitializeMetadataPointerInstruction({
        mint,
        authority: pointer.authority,
        metadataAddress: pointer.metadataAddress,
      }),
    );
  }
  instructions.push(
    getInitializeMint2Instruction(
      {
        mint,
        decimals: input.decimals,
        mintAuthority: owner.address,
        freezeAuthority: gives("freeze") ? none() : some(owner.address),
      },
      { programAddress },
    ),
  );

  let rent = mintRent;
  let metaplexFee = 0n;
  if (modern) {
    instructions.push(
      getInitializeTokenMetadataInstruction({
        metadata: mint,
        updateAuthority: owner.address,
        mint,
        mintAuthority: owner,
        name: input.name,
        symbol: input.symbol,
        uri: input.uri,
      }),
    );
    if (gives("metadata")) {
      instructions.push(
        ...(await revokeInstructions({ ...input, kinds: ["metadata"], metadataIn: "mint" })),
      );
    }
  } else {
    instructions.push(await createMetaplexMetadata(input, mint, owner.address));
    rent += await input.rent(METAPLEX_ACCOUNT_BYTES);
    metaplexFee = METAPLEX_FEE;
  }

  if (input.supply > 0n) {
    instructions.push(
      ...(await mintToInstructions({
        program: input.program,
        mint: input.mint,
        authority: input.owner,
        to: input.owner,
        amount: input.supply,
        decimals: input.decimals,
      })),
    );
    rent += await input.rent(ACCOUNT_BYTES[input.program]);
  }
  if (gives("mint")) {
    instructions.push(
      ...(await revokeInstructions({ ...input, kinds: ["mint"], metadataIn: undefined })),
    );
  }
  return { instructions, rent, metaplexFee };
}

/** An associated token account of a mint without account extensions (immutable owner in Token-2022). */
const ACCOUNT_BYTES: Readonly<Record<SolanaTokenProgram, number>> = {
  token: 165,
  "token-2022": 170,
};

export interface MintToInput {
  readonly program: SolanaTokenProgram;
  readonly mint: SolanaAddress;
  readonly authority: SolanaAddress;
  readonly to: SolanaAddress;
  readonly amount: bigint;
  readonly decimals: number;
}

/** Opens the recipient's token account if needed, then mints into it. */
export async function mintToInstructions(input: MintToInput): Promise<Instruction[]> {
  const authority = createNoopSigner(address(input.authority));
  const programAddress = tokenProgramAddress(input.program);
  const mint = address(input.mint);
  const owner = address(input.to);
  const [token] = await findAssociatedTokenPda({ owner, mint, tokenProgram: programAddress });
  return [
    getCreateAssociatedTokenIdempotentInstruction({
      payer: authority,
      ata: token,
      owner,
      mint,
      tokenProgram: programAddress,
    }),
    getMintToCheckedInstruction(
      { mint, token, mintAuthority: authority, amount: input.amount, decimals: input.decimals },
      { programAddress },
    ),
  ];
}

export interface RevokeInput {
  readonly program: SolanaTokenProgram;
  readonly mint: SolanaAddress;
  readonly owner: SolanaAddress;
  readonly kinds: readonly TokenAuthorityKind[];
  /** Where the token's name lives, which decides how its update authority is given up. */
  readonly metadataIn: "mint" | "metaplex" | undefined;
}

/** Gives authorities up for good: nobody can take them back. */
export async function revokeInstructions(input: RevokeInput): Promise<Instruction[]> {
  const owner = createNoopSigner(address(input.owner));
  const mint = address(input.mint);
  const programAddress = tokenProgramAddress(input.program);
  const built: Instruction[] = [];
  for (const kind of input.kinds) {
    if (kind !== "metadata") {
      built.push(
        getSetAuthorityInstruction(
          {
            owned: mint,
            owner,
            authorityType: kind === "mint" ? AuthorityType.MintTokens : AuthorityType.FreezeAccount,
            newAuthority: none(),
          },
          { programAddress },
        ),
      );
    } else if (input.metadataIn === "mint") {
      built.push(
        getUpdateTokenMetadataUpdateAuthorityInstruction({
          metadata: mint,
          updateAuthority: owner,
          newUpdateAuthority: none(),
        }),
      );
    } else if (input.metadataIn === "metaplex") {
      built.push(await freezeMetaplexMetadata(mint, owner.address));
    }
  }
  return built;
}

/**
 * `CreateMetadataAccountV3` (33): `DataV2`, `is_mutable`, no collection details. Layout from
 * idls/token_metadata.json in mpl-token-metadata at 7ce760f9e0. Metaplex's own Kit client needs an
 * older Kit (ADR-0023 §1).
 */
async function createMetaplexMetadata(
  { name, symbol, uri, revoke }: NativeTokenInput,
  mint: Address,
  owner: Address,
): Promise<Instruction> {
  return {
    programAddress: TOKEN_METADATA_PROGRAM_ADDRESS,
    accounts: [
      { address: await metadataAddress(mint), role: AccountRole.WRITABLE },
      { address: mint, role: AccountRole.READONLY },
      { address: owner, role: AccountRole.READONLY_SIGNER },
      { address: owner, role: AccountRole.WRITABLE_SIGNER },
      { address: owner, role: AccountRole.READONLY_SIGNER },
      { address: SYSTEM_PROGRAM_ADDRESS, role: AccountRole.READONLY },
    ],
    data: bytes(
      [33],
      borshString(name),
      borshString(symbol),
      borshString(uri),
      u16(0), // seller fee
      [0, 0, 0], // no creators, collection or uses
      [revoke.includes("metadata") ? 0 : 1], // is_mutable
      [0], // no collection details
    ),
  };
}

/**
 * `UpdateMetadataAccountV2` (15) with only `is_mutable = false`, which Metaplex never undoes. It
 * has no "no authority", so this is how a classic token's name becomes final.
 */
async function freezeMetaplexMetadata(mint: Address, owner: Address): Promise<Instruction> {
  return {
    programAddress: TOKEN_METADATA_PROGRAM_ADDRESS,
    accounts: [
      { address: await metadataAddress(mint), role: AccountRole.WRITABLE },
      { address: owner, role: AccountRole.READONLY_SIGNER },
    ],
    data: bytes([15, 0, 0, 0, 1, 0]),
  };
}
