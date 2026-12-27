import {
  TOKEN_METADATA_PROGRAM_ADDRESS,
  planNativeToken,
  tokenProgramAddress,
  type SolanaClients,
} from "@hilo/chain";
import { HiloError, type NativeTokenOptions, type TokenAuthority } from "@hilo/engine";
import { parseAmount, type SolanaAddress, type SolanaTokenRef } from "@hilo/graph";
import { amountText, describeSpends, networkName, solText, walletLine } from "../runs/solana-words";
import type { SolanaCreation } from "../tx/solana-pipeline";
import type { CreatePlanRequest, TokenProvider } from "./provider";

const MAX_U64 = (1n << 64n) - 1n;

const KEPT: Readonly<Record<TokenAuthority, string>> = {
  mint: "Kept by this wallet: it can make more tokens at any time",
  freeze: "Kept by this wallet: it can freeze anyone's tokens",
  metadata: "Kept by this wallet: it can change the name, symbol and file",
};
const GIVEN_UP: Readonly<Record<TokenAuthority, string>> = {
  mint: "None: the supply is final",
  freeze: "None: nobody can freeze tokens",
  metadata: "None: the name, symbol and file are final",
};

/** Plain tokens of Solana's own token programs, without a market. */
export class NativeProvider implements TokenProvider<"native"> {
  readonly id = "native";
  /** Metaplex's limits, kept for both standards: wallets and explorers expect them. */
  readonly limits = { name: 32, symbol: 10 };

  constructor(private readonly solana: SolanaClients) {}

  programFor({ standard }: NativeTokenOptions): SolanaAddress {
    return tokenProgramAddress(standard) as string as SolanaAddress;
  }

  async createToken(request: CreatePlanRequest<"native">): Promise<SolanaCreation> {
    const { chainKey, wallet, mint, name, symbol, uri, options } = request;
    const { standard, decimals, revoke } = options;
    const token: SolanaTokenRef = {
      family: "solana",
      chain: chainKey,
      address: mint,
      symbol,
      decimals,
      program: standard,
    };
    const supply = parseAmount(options.supply, token).raw;
    if (supply > MAX_U64) {
      throw new HiloError(
        "bad-value",
        `A supply of ${options.supply} with ${String(decimals)} decimals is more than a Solana token can hold. The most is ${amountText(token, MAX_U64)}: use fewer decimals or a smaller supply.`,
      );
    }
    if (supply === 0n && revoke.includes("mint")) {
      throw new HiloError(
        "bad-value",
        "A token with no supply and no mint authority could never have any supply. Set a supply, or keep the mint authority.",
      );
    }
    if (standard === "token") {
      await this.solana.requireProgram(
        chainKey,
        "Metaplex Token Metadata",
        TOKEN_METADATA_PROGRAM_ADDRESS,
      );
    }
    const plan = await planNativeToken({
      program: standard,
      mint,
      owner: wallet.address,
      name,
      symbol,
      uri,
      decimals,
      supply,
      revoke,
      rent: (bytes) => this.solana.rentExemption(chainKey, bytes),
    });
    const holder = (kind: TokenAuthority): string =>
      revoke.includes(kind) ? GIVEN_UP[kind] : KEPT[kind];
    return {
      instructions: plan.instructions,
      spends: [],
      rent: plan.rent + plan.metaplexFee,
      ...(supply > 0n ? { receives: { token: mint, amount: supply } } : {}),
      title: `Create token ${symbol}`,
      lines: [
        ["Wallet", walletLine(wallet)],
        ["Token", `${name} (${symbol})`],
        ["Standard", standard === "token" ? "SPL Token, with Metaplex metadata" : "Token-2022"],
        ["Decimals", String(decimals)],
        ["Supply", supply === 0n ? "None yet" : `${amountText(token, supply)}, all to this wallet`],
        ["Mint authority", holder("mint")],
        ["Freeze authority", holder("freeze")],
        ["Metadata authority", holder("metadata")],
        ["Metadata file", uri === "" ? "None" : uri],
        ["Account rent", `${solText(chainKey, plan.rent)}, for the token and its accounts`],
        ...(plan.metaplexFee > 0n
          ? [["Metaplex fee", solText(chainKey, plan.metaplexFee)] as const]
          : []),
        ["Network", networkName(chainKey)],
      ],
      describe: describeSpends(chainKey, token),
    };
  }
}
