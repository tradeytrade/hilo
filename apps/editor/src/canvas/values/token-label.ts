import { chainKeyOf, findChain, networkOfChain, type TokenRef } from "@hilo/graph";
import { homeChain } from "../../networks/script-network";

/**
 * "USDC · Base": the network, which the script chooses; the mode chooses its version. A token
 * that exists only on another version (a testnet's own) says which.
 */
export function tokenLabel(token: TokenRef): string {
  const key = chainKeyOf(token);
  const network = networkOfChain(key);
  const place =
    network !== undefined && homeChain(network.key) === key
      ? network.name
      : (findChain(key)?.name ?? key);
  return `${token.symbol} · ${place}`;
}
