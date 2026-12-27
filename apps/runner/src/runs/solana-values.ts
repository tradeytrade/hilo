import { HiloError } from "@hilo/engine";
import {
  addressFamily,
  type AnyAddress,
  type ChainRef,
  type SolanaAddress,
  type SolanaChainKey,
  type SolanaTokenRef,
  type TokenRef,
} from "@hilo/graph";

/** A Solana address for the Solana capabilities, or a readable refusal (see evm-values.ts). */
export function solanaAddress(address: AnyAddress): SolanaAddress {
  if (addressFamily(address) !== "solana") {
    throw new HiloError(
      "bad-value",
      `${address} is an EVM address; this step runs on a Solana network and needs a Solana address.`,
    );
  }
  return address as SolanaAddress;
}

export function solanaChain(chain: ChainRef): SolanaChainKey {
  if (chain.family !== "solana") {
    throw new HiloError(
      "bad-value",
      `${chain.key} is an EVM network; this step needs a Solana network.`,
    );
  }
  return chain.key;
}

export function solanaToken(token: TokenRef): SolanaTokenRef {
  if (token.family !== "solana") {
    throw new HiloError(
      "bad-value",
      `${token.symbol} is an EVM token; this step runs on a Solana network. Pick a token of that network.`,
    );
  }
  return token;
}
