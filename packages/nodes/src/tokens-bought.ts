import {
  chainKeyOf,
  decodeValue,
  indexGraph,
  moveToChain,
  type ChainKey,
  type Graph,
  type GraphNode,
  type TokenRef,
} from "@hilo/graph";
import { nodeRegistry } from "./registry";

/** The input that says what each block buys. */
const BOUGHT_PIN: Readonly<Record<string, string>> = {
  "action.buyToken": "token",
  "action.sellToken": "receive",
  "action.sellBatch": "receive",
};

/**
 * The tokens a script buys when it runs on `chain`, by address, as far as its blocks say it: typed
 * into the block, or wired from Token blocks and lists. Not the native coin, and not what is only
 * known once it runs.
 */
export function tokensBought(graph: Graph, chain: ChainKey): string[] {
  const moved = moveToChain(graph, nodeRegistry, chain);
  const index = indexGraph(moved, nodeRegistry);
  const seen = new Set<string>();

  const input = (node: GraphNode, pin: string): string[] => {
    const key = JSON.stringify([node.id, pin]);
    if (seen.has(key)) {
      return [];
    }
    seen.add(key);
    const edges = index.incoming(node.id, pin);
    return edges.length > 0
      ? edges.flatMap(({ from }) => output(from.node))
      : typed(node.literals[pin], chain);
  };
  const output = (nodeId: string): string[] => {
    const found = index.nodes.get(nodeId);
    if (found === undefined) {
      return [];
    }
    const { node, spec, pins } = found;
    const config = found.config as Readonly<Record<string, unknown>>;
    if (spec.configNetwork?.(config) !== undefined) {
      return []; // An address left behind on another network.
    }
    switch (node.type) {
      case "data.token":
        return [String(config.address)];
      case "list.tokens":
        return config.addresses as string[];
      case "core.reroute":
        return input(node, "in");
      case "flow.forEach":
        return input(node, "list");
      case "list.make":
        return Object.keys(pins.inputs).flatMap((pin) => input(node, pin));
      case "output.getVariable":
        return moved.nodes
          .filter((each) => each.type === "output.setVariable" && each.config.name === config.name)
          .flatMap((each) => input(each, "value"));
      default:
        return [];
    }
  };

  const bought = moved.nodes.flatMap((node) => {
    const pin = BOUGHT_PIN[node.type];
    seen.clear();
    return pin === undefined ? [] : input(node, pin);
  });
  const unique = new Map(bought.map((token) => [token.toLowerCase(), token]));
  return [...unique.values()].filter((token) => token !== "" && token !== "native");
}

function typed(literal: GraphNode["literals"][string] | undefined, chain: ChainKey): string[] {
  for (const type of ["token", "list<token>"] as const) {
    const decoded = literal === undefined ? undefined : decodeValue(type, literal);
    if (decoded?.ok === true) {
      const tokens = [decoded.typed.value].flat() as TokenRef[];
      return tokens.filter((token) => chainKeyOf(token) === chain).map(({ address }) => address);
    }
  }
  return [];
}
