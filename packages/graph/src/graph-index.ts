import type { Graph, GraphEdge, GraphNode } from "./graph-schema";
import type { NodeCatalog, NodePins, NodeSpec } from "./node-spec";
import { isExecPin } from "./pins";

/** A graph node with its spec, parsed config and the pins that config gives it. */
export interface ResolvedNode {
  readonly node: GraphNode;
  readonly spec: NodeSpec;
  readonly config: unknown;
  readonly pins: NodePins;
}

export interface IndexProblem {
  readonly code: "unknown-node-type" | "invalid-config";
  readonly nodeId: string;
  readonly message: string;
}

/** Lookup tables over a graph, shared by validation and the interpreter. */
export interface GraphIndex {
  /** Nodes with a known type and a valid config. */
  readonly nodes: ReadonlyMap<string, ResolvedNode>;
  readonly allNodeIds: ReadonlySet<string>;
  readonly problems: readonly IndexProblem[];
  outgoing(nodeId: string, pinId: string): readonly GraphEdge[];
  incoming(nodeId: string, pinId: string): readonly GraphEdge[];
  /** Node reached from one exec output, if wired. */
  execTarget(nodeId: string, pinId: string): string | undefined;
  /** Nodes reached from every exec output, in pin order. */
  execTargets(resolved: ResolvedNode): readonly string[];
  /** Nodes wired into the data inputs. */
  dataSources(resolved: ResolvedNode): readonly string[];
}

function groupBy(
  edges: readonly GraphEdge[],
  side: "from" | "to",
): ReadonlyMap<string, GraphEdge[]> {
  const map = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    const key = JSON.stringify([edge[side].node, edge[side].pin]);
    map.set(key, [...(map.get(key) ?? []), edge]);
  }
  return map;
}

export function indexGraph(graph: Graph, catalog: NodeCatalog): GraphIndex {
  const nodes = new Map<string, ResolvedNode>();
  const problems: IndexProblem[] = [];
  for (const node of graph.nodes) {
    const spec = catalog.get(node.type);
    if (spec === undefined) {
      problems.push({
        code: "unknown-node-type",
        nodeId: node.id,
        message: `This Hilo does not know the block type "${node.type}". Delete the block or update Hilo.`,
      });
      continue;
    }
    const config = spec.config.safeParse(node.config);
    if (!config.success) {
      const details = config.error.issues
        .map((issue) => [issue.path.map(String).join("."), issue.message].join(": "))
        .join("; ");
      problems.push({
        code: "invalid-config",
        nodeId: node.id,
        message: `${spec.title} has invalid settings. ${details}`,
      });
      continue;
    }
    nodes.set(node.id, { node, spec, config: config.data, pins: spec.pins(config.data) });
  }

  const byFrom = groupBy(graph.edges, "from");
  const byTo = groupBy(graph.edges, "to");
  const outgoing = (nodeId: string, pinId: string): readonly GraphEdge[] =>
    byFrom.get(JSON.stringify([nodeId, pinId])) ?? [];
  const incoming = (nodeId: string, pinId: string): readonly GraphEdge[] =>
    byTo.get(JSON.stringify([nodeId, pinId])) ?? [];
  const execTarget = (nodeId: string, pinId: string): string | undefined =>
    outgoing(nodeId, pinId)[0]?.to.node;

  return {
    nodes,
    allNodeIds: new Set(graph.nodes.map((node) => node.id)),
    problems,
    outgoing,
    incoming,
    execTarget,
    execTargets: ({ node, pins }) =>
      Object.entries(pins.outputs)
        .filter(([, pin]) => isExecPin(pin))
        .flatMap(([pinId]) => outgoing(node.id, pinId).map((edge) => edge.to.node)),
    dataSources: ({ node, pins }) =>
      Object.entries(pins.inputs)
        .filter(([, pin]) => !isExecPin(pin))
        .flatMap(([pinId]) => incoming(node.id, pinId).map((edge) => edge.from.node)),
  };
}
