import { HiloError } from "@hilo/engine";
import type {
  Address,
  AnyAddress,
  ChainRef,
  EvmChainRef,
  EvmTokenRef,
  EvmWalletRef,
  TokenRef,
  WalletRef,
} from "@hilo/graph";

// The EVM capabilities (viem, the exchanges) take EVM values only. Validation keeps a block on one
// family, so these refusals are a last line of defence, worded for the person reading the run.

export function evmChain(chain: ChainRef): EvmChainRef {
  if (chain.family === "solana") {
    throw new HiloError(
      "bad-value",
      `${chain.key} is a Solana network; this step needs an EVM network.`,
    );
  }
  return chain;
}

export function evmToken(token: TokenRef): EvmTokenRef {
  if (token.family === "solana") {
    throw new HiloError(
      "bad-value",
      `${token.symbol} is a Solana token; this step runs on an EVM network. Pick a token of that network.`,
    );
  }
  return token;
}

export function evmAddress(address: AnyAddress): Address {
  if (!address.startsWith("0x")) {
    throw new HiloError(
      "bad-value",
      `${address} is a Solana address; this step runs on an EVM network and needs a 0x address.`,
    );
  }
  return address as Address;
}

export function evmWallet(wallet: WalletRef): EvmWalletRef {
  if (wallet.family === "solana") {
    throw new HiloError(
      "bad-value",
      `${wallet.label} is a Solana wallet; this step runs on an EVM network. Choose an EVM wallet.`,
    );
  }
  return wallet;
}
