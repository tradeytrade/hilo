import { familyOfKey, type ChainFamily, type Graph } from "@hilo/graph";

/** A script is EVM or Solana: its default network says which, and the mode picks the network. */
export function scriptFamily(graph: Pick<Graph, "settings">): ChainFamily {
  return familyOfKey(graph.settings.chainDefault);
}
