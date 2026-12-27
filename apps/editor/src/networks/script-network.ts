import {
  DEFAULT_NETWORK,
  networkOfChain,
  requireNetwork,
  versionOf,
  type ChainKey,
  type Graph,
  type NetworkKey,
} from "@hilo/graph";

/** The network a script is on. The mode decides which version of it a run uses. */
export function scriptNetwork(graph: Pick<Graph, "settings">): NetworkKey {
  return networkOfChain(graph.settings.chainDefault)?.key ?? DEFAULT_NETWORK.evm;
}

/** The chain a script on this network is kept with: its fork, where nothing real is at stake. */
export function homeChain(network: NetworkKey): ChainKey {
  const chain = versionOf(network, "fork") ?? versionOf(network, "testnet");
  if (chain === undefined) {
    throw new Error(`${requireNetwork(network).name} has no fork or testnet.`);
  }
  return chain;
}
