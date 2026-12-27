import { formatUnits, parseAmount } from "./amount";
import { chainKeyOf, chainRef, familyOfKey, nativeToken, type ChainKey } from "./chains";
import { indexGraph, type GraphIndex, type ResolvedNode } from "./graph-index";
import type { Graph, GraphNode } from "./graph-schema";
import { networkOfChain, requireNetwork, type NetworkKey } from "./networks";
import type { NetworkMove, NodeCatalog } from "./node-spec";
import { STABLECOINS, knownStablecoin } from "./stablecoins";
import { decodeValue, encodeValue, type Amount, type Json, type TokenRef } from "./values";

type Literal = GraphNode["literals"][string];

/** The token's counterpart on `to`, or undefined if Hilo does not know its address there. */
function movedToken(token: TokenRef, to: ChainKey): TokenRef | undefined {
  if (token.address === "native") {
    return nativeToken(to);
  }
  return knownStablecoin(token.address) === undefined ? undefined : STABLECOINS[to];
}

/** The same number of another token: 5 USDC becomes 5 USDT, whatever their decimals. */
function sameNumber(amount: Amount, token: TokenRef): Amount {
  const [whole = "0", fraction = ""] = formatUnits(amount.raw, amount.decimals).split(".");
  const kept = fraction.slice(0, token.decimals);
  return parseAmount(kept === "" ? whole : `${whole}.${kept}`, token);
}

function onNetwork(chain: string, network: NetworkKey): boolean {
  return networkOfChain(chain)?.key === network;
}

function movedLiteral(literal: Literal, from: NetworkKey, to: ChainKey): Literal {
  // Text and numbers belong to no network, and most literals are one of those.
  if (typeof literal !== "object" || literal === null) {
    return literal;
  }
  const chain = decodeValue("chain", literal);
  if (chain.ok && chain.typed.type === "chain") {
    return onNetwork(chain.typed.value.key, from)
      ? toLiteral(encodeValue({ type: "chain", value: chainRef(to) }).value)
      : literal;
  }
  const token = decodeValue("token", literal);
  if (token.ok && token.typed.type === "token") {
    const moved = onNetwork(chainKeyOf(token.typed.value), from)
      ? movedToken(token.typed.value, to)
      : undefined;
    return moved === undefined
      ? literal
      : toLiteral(encodeValue({ type: "token", value: moved }).value);
  }
  const amount = decodeValue("amount", literal);
  if (amount.ok && amount.typed.type === "amount") {
    const { value } = amount.typed;
    const moved = onNetwork(chainKeyOf(value.token), from)
      ? movedToken(value.token, to)
      : undefined;
    return moved === undefined
      ? literal
      : toLiteral(encodeValue({ type: "amount", value: sameNumber(value, moved) }).value);
  }
  return literal;
}

/** Encoded values are plain JSON; the two types differ only in `readonly`. */
function toLiteral(json: Json): Literal {
  return json as Literal;
}

/** The config with some settings changed; `undefined` removes one. */
function withSettings(
  config: GraphNode["config"],
  changes: Readonly<Record<string, Literal | undefined>>,
): GraphNode["config"] {
  const next: GraphNode["config"] = {};
  for (const [name, value] of Object.entries({ ...config, ...changes })) {
    if (value !== undefined) {
      next[name] = value;
    }
  }
  return next;
}

/** Whether the block's own Network input points at another network than the script's. */
function pinnedElsewhere(resolved: ResolvedNode, index: GraphIndex, script: NetworkKey): boolean {
  return Object.entries(resolved.pins.inputs).some(([pinId, pin]) => {
    if (pin.type !== "chain") {
      return false;
    }
    const keys = index.incoming(resolved.node.id, pinId).flatMap((edge) => {
      const source = index.nodes.get(edge.from.node);
      const key = source?.spec.configChain?.(source.config);
      return key === undefined ? [] : [key];
    });
    const literal = resolved.node.literals[pinId];
    const decoded = literal === undefined ? undefined : decodeValue("chain", literal);
    if (keys.length === 0 && decoded?.ok === true && decoded.typed.type === "chain") {
      keys.push(decoded.typed.value.key as ChainKey);
    }
    return keys.some((key) => !onNetwork(key, script));
  });
}

/**
 * The script on another network, or on another version of its own (its fork or its testnet). What
 * pointed at the script's network follows it: Chain blocks, native coins and the default
 * stablecoin, with their numbers unchanged. Anything set to a different network on purpose stays.
 * Other tokens keep their address, and validation asks for the new one (`findForeignTokens`).
 */
export function moveToChain(graph: Graph, catalog: NodeCatalog, to: ChainKey): Graph {
  const from = networkOfChain(graph.settings.chainDefault);
  const target = networkOfChain(to);
  if (from === undefined || target === undefined) {
    return graph;
  }
  const move: NetworkMove = {
    from: from.key,
    to,
    toNetwork: target.key,
    address: (address) => {
      const known = knownStablecoin(address);
      return known?.network !== from.key ? undefined : STABLECOINS[to]?.address;
    },
  };
  const index = indexGraph(graph, catalog);
  const nodes = graph.nodes.map((node): GraphNode => {
    const resolved = index.nodes.get(node.id);
    const elsewhere = resolved !== undefined && pinnedElsewhere(resolved, index, from.key);
    const config =
      elsewhere || resolved?.spec.moveConfig === undefined
        ? node.config
        : withSettings(node.config, resolved.spec.moveConfig(resolved.config, move));
    const literals = Object.fromEntries(
      Object.entries(node.literals).map(([pin, literal]) => [
        pin,
        movedLiteral(literal, from.key, to),
      ]),
    );
    const same =
      JSON.stringify([config, literals]) === JSON.stringify([node.config, node.literals]);
    // Unchanged blocks keep their identity, so the canvas does not draw them again.
    return same ? node : { ...node, config, literals };
  });
  return { ...graph, settings: { ...graph.settings, chainDefault: to }, nodes };
}

export interface ForeignToken {
  readonly nodeId: string;
  readonly pinId?: string;
  readonly message: string;
}

/**
 * Tokens of a network where nothing in the script runs: usually left behind when the script moved.
 * A token has another address on each network, so only the user can say which one is meant.
 */
export function findForeignTokens(graph: Graph, index: GraphIndex): ForeignToken[] {
  const script = networkOfChain(graph.settings.chainDefault);
  if (script === undefined) {
    return [];
  }
  const used = new Set<NetworkKey>([script.key]);
  const use = (chain: string | undefined): void => {
    const network = chain === undefined ? undefined : networkOfChain(chain);
    if (network !== undefined) {
      used.add(network.key);
    }
  };
  const found: (ForeignToken & { readonly network: NetworkKey })[] = [];
  for (const { node, spec, config, pins } of index.nodes.values()) {
    use(spec.configChain?.(config));
    const left = spec.configNetwork?.(config);
    if (left !== undefined) {
      found.push({
        nodeId: node.id,
        network: left,
        message: `${spec.title}: this token is on ${requireNetwork(left).name}. Paste its address on ${script.name}.`,
      });
    }
    for (const [pinId, pin] of Object.entries(pins.inputs)) {
      const literal = node.literals[pinId];
      if (literal === undefined || index.incoming(node.id, pinId).length > 0) {
        continue;
      }
      const decoded =
        pin.type === "chain" || pin.type === "token" || pin.type === "amount"
          ? decodeValue(pin.type, literal)
          : undefined;
      if (decoded?.ok !== true) {
        continue;
      }
      if (decoded.typed.type === "chain") {
        use(decoded.typed.value.key);
        continue;
      }
      const token =
        decoded.typed.type === "token"
          ? decoded.typed.value
          : decoded.typed.type === "amount"
            ? decoded.typed.value.token
            : undefined;
      const network = token === undefined ? undefined : networkOfChain(chainKeyOf(token));
      // Two families at once is reported in its own words (`findFamilyConflicts`).
      if (token !== undefined && network?.family === familyOfKey(graph.settings.chainDefault)) {
        found.push({
          nodeId: node.id,
          pinId,
          network: network.key,
          message: `${spec.title}: ${token.symbol} here is on ${network.name}, but the script runs on ${script.name}. Choose a token on ${script.name}.`,
        });
      }
    }
  }
  return found
    .filter(({ network }) => !used.has(network))
    .map(({ network: _network, ...token }) => token);
}
