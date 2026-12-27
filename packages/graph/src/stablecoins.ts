import type { ChainKey } from "./chains";
import { networkOfChain, type NetworkKey } from "./networks";
import type { AnyAddress, SolanaAddress, TokenRef } from "./values";

/**
 * Sources (ADR-0020, ADR-0024), read 2026-12-20:
 * - USDC: https://developers.circle.com/stablecoins/usdc-contract-addresses
 * - USDT on BNB Chain: https://tokens.pancakeswap.finance/pancakeswap-extended.json ("Binance
 *   Pegged USDT"). Circle issues no USDC there. It has 18 decimals, not 6.
 */
const evm = (chainId: number, address: `0x${string}`, symbol = "USDC", decimals = 6): TokenRef => ({
  family: "evm",
  chainId,
  address,
  symbol,
  decimals,
});
const solana = (chain: "solana-fork" | "solana-devnet" | "solana", address: string): TokenRef => ({
  family: "solana",
  chain,
  address: address as SolanaAddress,
  symbol: "USDC",
  decimals: 6,
  program: "token",
});

const USDC_ETHEREUM = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"; // read 2026-12-22
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const USDC_ARBITRUM = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831";
const USDC_OPTIMISM = "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85";
const USDC_POLYGON = "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359";
const USDT_BNB = "0x55d398326f99059fF775485246999027B3197955";
const USDC_SOLANA = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

/**
 * The stablecoin templates suggest on each chain, and the one token a script takes along when it
 * moves to another network. A fork has its mainnet's. The runner still reads every token from the
 * chain: nothing here decides what is sent.
 */
export const STABLECOINS: Partial<Record<ChainKey, TokenRef>> = {
  "anvil-base-fork": evm(31337, USDC_BASE),
  base: evm(8453, USDC_BASE),
  "base-sepolia": evm(84532, "0x036CbD53842c5426634e7929541eC2318f3dCF7e"),
  "anvil-arbitrum-fork": evm(31338, USDC_ARBITRUM),
  arbitrum: evm(42161, USDC_ARBITRUM),
  "arbitrum-sepolia": evm(421614, "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d"),
  "anvil-optimism-fork": evm(31339, USDC_OPTIMISM),
  optimism: evm(10, USDC_OPTIMISM),
  "op-sepolia": evm(11155420, "0x5fd84259d66Cd46123540766Be93DFE6D43130D7"),
  "anvil-polygon-fork": evm(31340, USDC_POLYGON),
  polygon: evm(137, USDC_POLYGON),
  "polygon-amoy": evm(80002, "0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582"),
  ethereum: evm(1, USDC_ETHEREUM),
  sepolia: evm(11155111, "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238"),
  "anvil-bnb-fork": evm(31341, USDT_BNB, "USDT", 18),
  bnb: evm(56, USDT_BNB, "USDT", 18),
  "solana-fork": solana("solana-fork", USDC_SOLANA),
  solana: solana("solana", USDC_SOLANA),
};

function same(a: string, b: string): boolean {
  // EVM addresses differ only in case; base58 is case-sensitive.
  return a.startsWith("0x") ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** The known stablecoin at this address, and where: for "it is USDC on Base" and for moving it. */
export function knownStablecoin(
  address: AnyAddress | "native",
): { readonly token: TokenRef; readonly network: NetworkKey } | undefined {
  for (const [chain, token] of Object.entries(STABLECOINS)) {
    const network = networkOfChain(chain);
    if (network !== undefined && same(token.address, address)) {
      return { token, network: network.key };
    }
  }
  return undefined;
}
