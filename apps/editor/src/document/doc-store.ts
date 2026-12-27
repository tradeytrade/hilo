import {
  GraphSchema,
  isExecPin,
  moveToChain,
  type ChainKey,
  type Graph,
  type GraphEdge,
  type GraphNode,
  type NetworkKey,
} from "@hilo/graph";
import { nodeRegistry } from "@hilo/nodes";
import { temporal } from "zundo";
import { create } from "zustand";
import { homeChain, scriptNetwork } from "../networks/script-network";
import { checkConnection, type PinRef } from "./connections";
import { newId } from "./ids";
import { pinsOf } from "./node-types";

export type GraphComment = Graph["comments"][number];
export type Json = GraphNode["literals"][string];
export interface Point {
  readonly x: number;
  readonly y: number;
}

export function emptyGraph(name = "Untitled script"): Graph {
  return GraphSchema.parse({
    schemaVersion: 1,
    id: newId("scr"),
    name,
    settings: {},
    nodes: [],
    edges: [],
  });
}

export interface Elements {
  readonly nodes?: readonly GraphNode[];
  readonly edges?: readonly GraphEdge[];
  readonly comments?: readonly GraphComment[];
}

/** The open script. Every action is one undo step. */
export interface DocState {
  readonly doc: Graph;
  /** Replaces the whole script and forgets the undo history. */
  load: (doc: Graph) => void;
  rename: (name: string) => void;
  /** The network the script uses when it runs in the runner on its own (schedules). */
  /** Moves the script to another network: its coin and stablecoin follow, as one undo step. */
  setNetwork: (network: NetworkKey) => void;
  /** Moves the script to one version of a network, such as the testnet a schedule runs on. */
  moveTo: (chain: ChainKey) => void;
  add: (elements: Elements) => void;
  remove: (ids: ReadonlySet<string>) => void;
  move: (positions: ReadonlyMap<string, Point>) => void;
  setConfig: (nodeId: string, config: GraphNode["config"]) => void;
  /** `undefined` clears the literal. */
  setLiteral: (nodeId: string, pinId: string, value: Json | undefined) => void;
  /** Adds a wire, replacing any wire that cannot coexist with it. Returns why it could not. */
  connect: (from: PinRef, to: PinRef) => string | undefined;
  /** Adds a block already wired to another one, as one undo step. */
  addConnected: (node: GraphNode, from: PinRef, to: PinRef) => void;
  /** Moves an existing wire to other pins. */
  reconnect: (edgeId: string, from: PinRef, to: PinRef) => string | undefined;
  /** Splits a wire with a reroute point. */
  insertReroute: (edgeId: string, position: Point) => void;
  updateComment: (id: string, patch: Partial<Omit<GraphComment, "id">>) => void;
}

/** Wires that must go when `from → to` is added: one per exec output, one per data input. */
function withoutRivals(
  doc: Graph,
  edges: readonly GraphEdge[],
  from: PinRef,
  to: PinRef,
): GraphEdge[] {
  const source = doc.nodes.find((node) => node.id === from.node);
  const pin = source && pinsOf(source).outputs[from.pin];
  const exec = pin !== undefined && isExecPin(pin);
  return edges.filter((edge) => {
    const same = (a: PinRef, b: PinRef): boolean => a.node === b.node && a.pin === b.pin;
    return exec ? !same(edge.from, from) : !same(edge.to, to);
  });
}

/** Drops wires and literals that no longer have a pin. */
function prune(doc: Graph): Graph {
  const pins = new Map(doc.nodes.map((node) => [node.id, pinsOf(node)]));
  const edges = doc.edges.filter(
    ({ from, to }) =>
      pins.get(from.node)?.outputs[from.pin] !== undefined &&
      pins.get(to.node)?.inputs[to.pin] !== undefined,
  );
  return edges.length === doc.edges.length ? doc : { ...doc, edges };
}

const sameDoc = (a: { doc: Graph }, b: { doc: Graph }): boolean => a.doc === b.doc;

export const useDocStore = create<DocState>()(
  temporal(
    (set, get) => {
      const update = (change: (doc: Graph) => Graph): void => {
        const doc = change(get().doc);
        if (doc !== get().doc) {
          set({ doc });
        }
      };
      const patchNode = (id: string, change: (node: GraphNode) => GraphNode): void => {
        update((doc) =>
          prune({ ...doc, nodes: doc.nodes.map((n) => (n.id === id ? change(n) : n)) }),
        );
      };
      return {
        doc: emptyGraph(),
        load: (doc) => {
          set({ doc });
          useDocStore.temporal.getState().clear();
        },
        rename: (name) => {
          const trimmed = name.trim();
          if (trimmed !== "" && trimmed !== get().doc.name) {
            update((doc) => ({ ...doc, name: trimmed }));
          }
        },
        setNetwork: (network) => {
          if (scriptNetwork(get().doc) !== network) {
            get().moveTo(homeChain(network));
          }
        },
        moveTo: (chain) => {
          if (get().doc.settings.chainDefault !== chain) {
            update((doc) => moveToChain(doc, nodeRegistry, chain));
          }
        },
        add: ({ nodes = [], edges = [], comments = [] }) => {
          update((doc) =>
            prune({
              ...doc,
              nodes: [...doc.nodes, ...nodes],
              edges: [...doc.edges, ...edges],
              comments: [...doc.comments, ...comments],
            }),
          );
        },
        remove: (ids) => {
          if (ids.size === 0) {
            return;
          }
          update((doc) => ({
            ...doc,
            nodes: doc.nodes.filter((node) => !ids.has(node.id)),
            edges: doc.edges.filter(
              ({ id, from, to }) => !ids.has(id) && !ids.has(from.node) && !ids.has(to.node),
            ),
            comments: doc.comments.filter((comment) => !ids.has(comment.id)),
          }));
        },
        move: (positions) => {
          let changed = false;
          const moved = <T extends Point>(id: string, at: T): T => {
            const to = positions.get(id);
            if (to === undefined || (to.x === at.x && to.y === at.y)) {
              return at;
            }
            changed = true;
            return { ...at, x: to.x, y: to.y };
          };
          update((doc) => {
            const nodes = doc.nodes.map((node) => {
              const position = moved(node.id, node.position);
              return position === node.position ? node : { ...node, position };
            });
            const comments = doc.comments.map((comment) => {
              const rect = moved(comment.id, comment.rect);
              return rect === comment.rect ? comment : { ...comment, rect };
            });
            return changed ? { ...doc, nodes, comments } : doc;
          });
        },
        setConfig: (nodeId, config) => {
          patchNode(nodeId, (node) => ({ ...node, config }));
        },
        setLiteral: (nodeId, pinId, value) => {
          patchNode(nodeId, (node) => {
            const { [pinId]: _old, ...rest } = node.literals;
            return { ...node, literals: value === undefined ? rest : { ...rest, [pinId]: value } };
          });
        },
        connect: (from, to) => {
          const check = checkConnection(get().doc, from, to);
          if (!check.ok) {
            return check.reason;
          }
          update((doc) => ({
            ...doc,
            edges: [...withoutRivals(doc, doc.edges, from, to), { id: newId("e"), from, to }],
          }));
          return undefined;
        },
        addConnected: (node, from, to) => {
          update((doc) => {
            const added = { ...doc, nodes: [...doc.nodes, node] };
            return {
              ...added,
              edges: [...withoutRivals(added, doc.edges, from, to), { id: newId("e"), from, to }],
            };
          });
        },
        reconnect: (edgeId, from, to) => {
          const { doc } = get();
          const others = doc.edges.filter((edge) => edge.id !== edgeId);
          const check = checkConnection({ ...doc, edges: others }, from, to);
          if (!check.ok) {
            return check.reason;
          }
          update(() => ({
            ...doc,
            edges: [...withoutRivals(doc, others, from, to), { id: edgeId, from, to }],
          }));
          return undefined;
        },
        insertReroute: (edgeId, position) => {
          update((doc) => {
            const edge = doc.edges.find(({ id }) => id === edgeId);
            const source = edge && doc.nodes.find((node) => node.id === edge.from.node);
            const type = source && pinsOf(source).outputs[edge.from.pin]?.type;
            if (edge === undefined || type === undefined) {
              return doc;
            }
            const id = newId("n");
            return {
              ...doc,
              nodes: [
                ...doc.nodes,
                { id, type: "core.reroute", position, config: { type }, literals: {} },
              ],
              edges: [
                ...doc.edges.filter((other) => other.id !== edgeId),
                { id: newId("e"), from: edge.from, to: { node: id, pin: "in" } },
                { id: newId("e"), from: { node: id, pin: "out" }, to: edge.to },
              ],
            };
          });
        },
        updateComment: (id, patch) => {
          update((doc) => ({
            ...doc,
            comments: doc.comments.map((comment) =>
              comment.id === id ? { ...comment, ...patch } : comment,
            ),
          }));
        },
      };
    },
    { partialize: ({ doc }) => ({ doc }), equality: sameDoc, limit: 200 },
  ),
);

export function undo(): void {
  useDocStore.temporal.getState().undo();
}

export function redo(): void {
  useDocStore.temporal.getState().redo();
}
