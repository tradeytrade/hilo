import { WRAPPED_SOL_MINT, type MintInfo, type SolanaClients } from "@hilo/chain";
import { HiloError } from "@hilo/engine";
import {
  findChain,
  formatAmount,
  nativeToken,
  type SolanaAddress,
  type SolanaChainKey,
  type SolanaTokenRef,
  type TokenRef,
  type TxHash,
} from "@hilo/graph";
import type { SolanaSettled, SolanaWalletOfIntent } from "../tx/solana-pipeline";
import type { Spend } from "../tx/tx-store";
import { solanaToken } from "./solana-values";

/** Checks and wording shared by every Solana action. */

export type MintToken = SolanaTokenRef & { readonly address: SolanaAddress };

export function isMint(token: SolanaTokenRef): token is MintToken {
  return token.address !== "native";
}

export function tokenLine(token: SolanaTokenRef): string {
  return isMint(token) ? `${token.symbol} (${token.address})` : `${token.symbol} (native coin)`;
}

export function walletLine(wallet: SolanaWalletOfIntent): string {
  return `${wallet.label} (${wallet.address})`;
}

export function amountText(token: SolanaTokenRef, raw: bigint): string {
  return formatAmount({ raw, decimals: token.decimals, token });
}

export function solText(chainKey: SolanaChainKey, lamports: bigint): string {
  return amountText(nativeToken(chainKey), lamports);
}

export function networkName(chainKey: SolanaChainKey): string {
  return findChain(chainKey)?.name ?? chainKey;
}

export function rentLine(
  chainKey: SolanaChainKey,
  rent: bigint,
  whose: string,
  token: SolanaTokenRef,
): string {
  return `${solText(chainKey, rent)}, to open ${whose} ${token.symbol} account`;
}

export function txHash({ tx }: SolanaSettled): TxHash {
  return { family: "solana", chain: tx.chainKey, hash: tx.hash };
}

/** Words a spend of SOL or of the step's own tokens; any other is shown by its mint. */
export function describeSpends(
  chainKey: SolanaChainKey,
  ...tokens: SolanaTokenRef[]
): (spend: Spend) => string {
  const known = [nativeToken(chainKey), ...tokens];
  return ({ token, amount }) => {
    const found = known.find((candidate) => candidate.address === token);
    if (found !== undefined) {
      return amountText(found, amount);
    }
    return token === WRAPPED_SOL_MINT
      ? `${solText(chainKey, amount)} (wrapped)`
      : `${amount.toString()} units of token ${token}`;
  };
}

/** The token as the chain describes it; a script's symbol and decimals are never trusted. */
export async function verifiedToken(
  solana: SolanaClients,
  chainKey: SolanaChainKey,
  script: TokenRef,
): Promise<MintInfo> {
  const network = networkName(chainKey);
  const token = solanaToken(script);
  if (token.chain !== chainKey) {
    throw new HiloError(
      "bad-value",
      `${token.symbol} here is a token of ${networkName(token.chain)}, but this step runs on ${network}. Pick the token again for ${network}.`,
    );
  }
  const real = await solana.describeToken(chainKey, token.address);
  const { symbol, decimals } = real.token;
  if (symbol !== token.symbol || decimals !== token.decimals) {
    throw new HiloError(
      "bad-value",
      `The script calls ${isMint(token) ? token.address : "the native coin"} "${token.symbol}" with ${String(token.decimals)} decimals, but on ${network} it is "${symbol}" with ${String(decimals)} decimals. Nothing was sent: the amounts shown would be wrong. Pick the token again with a Token block.`,
    );
  }
  if (real.transferHook) {
    throw new HiloError(
      "bad-value",
      `${symbol} runs its own program on every transfer (a transfer hook). Hilo does not support such tokens yet.`,
    );
  }
  return real;
}

/** Funds sent to a token account, a mint or a program are usually lost. */
export async function requireWalletAddress(
  solana: SolanaClients,
  chainKey: SolanaChainKey,
  to: SolanaAddress,
): Promise<void> {
  const kind = await solana.accountKind(chainKey, to);
  if (kind === "token") {
    throw new HiloError(
      "bad-value",
      `Refusing to send to ${to}: it is a token or a token account, not a wallet. Use the address of the wallet that owns it.`,
    );
  }
  if (kind === "program") {
    throw new HiloError(
      "bad-value",
      `Refusing to send to ${to}: it is a program, so the funds would be lost.`,
    );
  }
}
