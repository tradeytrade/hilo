import type { RunnerChain } from "./types";

/** A 429 this recent still explains slow balances and prices. */
export const LIMITED_FOR_MS = 60_000;

/** What the note says about a Solana network's RPC, or undefined when there is nothing to say. */
export function endpointAdvice(chain: RunnerChain | undefined): string | undefined {
  const endpoint = chain?.endpoint;
  if (chain === undefined || endpoint === undefined) {
    return undefined;
  }
  if (endpoint.kind === "public") {
    return `${chain.name} uses Solana's public RPC, which is slow and limits requests. For a faster one, set ${endpoint.envVar} in .env to a provider URL with your own key, then restart Hilo.`;
  }
  if (endpoint.kind === "local" && endpoint.upstream?.kind === "public") {
    return `The fork reads mainnet's accounts through Solana's public RPC, so the first read of each is slow. Set ${endpoint.upstream.envVar} in .env to a provider URL with your own key, then restart Hilo.`;
  }
  return undefined;
}
