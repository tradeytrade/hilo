import type { GraphEdge, GraphNode, PinType } from "@hilo/graph";
import type { Edge, Node, OnNodesChange } from "@xyflow/react";
import { create } from "zustand";
import { pinsMatch } from "../document/connections";
import { useDocStore, type GraphComment, type Point } from "../document/doc-store";
import { pinsOf, titleOf } from "../document/node-types";

export type BlockNode = Node<{ readonly node: GraphNode }, "block">;
export type RerouteNode = Node<{ readonly node: GraphNode }, "reroute">;
export type CommentNode = Node<{ readonly comment: GraphComment }, "comment">;
export type FlowNode = BlockNode | RerouteNode | CommentNode;

export type WireEdge = Edge<
  { readonly edge: GraphEdge; readonly pinType: PinType; readonly converts: boolean },
  "wire"
>;

interface FlowState {
  readonly nodes: FlowNode[];
  readonly edges: WireEdge[];
  onNodesChange: OnNodesChange<FlowNode>;
  select: (ids: ReadonlySet<string>) => void;
  selectEdge: (id: string, selected: boolean) => void;
  /** Remembers what a comment frame contains, so dragging it carries the contents along. */
  beginDrag: (node: FlowNode) => void;
}

/** IDs carried along by the comment frame being dragged. */
let carried: { readonly frame: string; readonly ids: ReadonlySet<string> } | undefined;

function contains(frame: GraphComment, at: Point): boolean {
  const { x, y, w, h } = frame.rect;
  return at.x >= x && at.y >= y && at.x <= x + w && at.y <= y + h;
}

/** Writes finished moves to the document, as a single undo step. */
function commitMoves(nodes: readonly FlowNode[]): void {
  useDocStore.getState().move(new Map(nodes.map((node) => [node.id, node.position])));
}

export const useFlowStore = create<FlowState>((set, get) => ({
  nodes: [],
  edges: [],
  onNodesChange: (changes) => {
    const moves = changes.getByType("position");
    const frameMove = moves.find((move) => move.id === carried?.frame);
    if (carried !== undefined && frameMove?.position !== undefined) {
      const before = get().nodes.find((node) => node.id === carried?.frame)?.position;
      if (before !== undefined) {
        const dx = frameMove.position.x - before.x;
        const dy = frameMove.position.y - before.y;
        const moving = new Set(moves.map((move) => move.id));
        for (const node of get().nodes) {
          if (carried.ids.has(node.id) && !moving.has(node.id)) {
            changes.add({
              id: node.id,
              type: "position",
              position: { x: node.position.x + dx, y: node.position.y + dy },
            });
          }
        }
      }
    }
    const nodes = changes.applyTo(get().nodes);
    set({ nodes });
    if (moves.length > 0 && moves.every((move) => move.dragging !== true)) {
      carried = undefined;
      commitMoves(nodes);
    }
  },
  select: (ids) => {
    set(({ nodes, edges }) => ({
      nodes: nodes.map((node) =>
        (node.selected ?? false) === ids.has(node.id)
          ? node
          : { ...node, selected: ids.has(node.id) },
      ),
      edges: edges.map((edge) =>
        (edge.selected ?? false) === ids.has(edge.id)
          ? edge
          : { ...edge, selected: ids.has(edge.id) },
      ),
    }));
  },
  selectEdge: (id, selected) => {
    set(({ edges }) => ({
      edges: edges.map((edge) =>
        edge.id === id && (edge.selected ?? false) !== selected ? { ...edge, selected } : edge,
      ),
    }));
  },
  beginDrag: (dragged) => {
    carried = undefined;
    if (dragged.type === "comment") {
      const frame = dragged.data.comment;
      const ids = get()
        .nodes.filter((node) => node.id !== dragged.id && contains(frame, node.position))
        .map((node) => node.id);
      carried = { frame: dragged.id, ids: new Set(ids) };
    }
  },
}));

export function selectedIds(): Set<string> {
  const { nodes, edges } = useFlowStore.getState();
  return new Set(
    [...nodes, ...edges].filter(({ selected }) => selected === true).map(({ id }) => id),
  );
}

function syncNodes(previous: readonly FlowNode[]): FlowNode[] {
  const { doc } = useDocStore.getState();
  const old = new Map(previous.map((node) => [node.id, node]));
  const frames = doc.comments.map((comment): FlowNode => {
    const before = old.get(comment.id);
    if (before?.type === "comment" && before.data.comment === comment) {
      return before;
    }
    const { x, y, w, h } = comment.rect;
    return {
      ...(before?.type === "comment" ? before : {}),
      id: comment.id,
      type: "comment",
      position: { x, y },
      width: w,
      height: h,
      // Selecting raises a node by 1000; a frame must stay behind its blocks even then.
      zIndex: -1001,
      dragHandle: ".hilo-comment-header",
      style: { pointerEvents: "none" },
      data: { comment },
      ariaLabel: `Comment: ${comment.text}`,
    };
  });
  const blocks = doc.nodes.map((node): FlowNode => {
    const before = old.get(node.id);
    if (before?.type !== "comment" && before?.data.node === node) {
      return before;
    }
    const base = { id: node.id, position: node.position, data: { node }, ariaLabel: titleOf(node) };
    return node.type === "core.reroute"
      ? { ...(before?.type === "reroute" ? before : {}), ...base, type: "reroute" }
      : { ...(before?.type === "block" ? before : {}), ...base, type: "block" };
  });
  return [...frames, ...blocks];
}

function syncEdges(previous: readonly WireEdge[]): WireEdge[] {
  const { doc } = useDocStore.getState();
  const old = new Map(previous.map((edge) => [edge.id, edge]));
  const pins = new Map(doc.nodes.map((node) => [node.id, pinsOf(node)]));
  return doc.edges.flatMap((edge): WireEdge[] => {
    const output = pins.get(edge.from.node)?.outputs[edge.from.pin];
    const input = pins.get(edge.to.node)?.inputs[edge.to.pin];
    if (output === undefined || input === undefined) {
      return [];
    }
    const before = old.get(edge.id);
    if (before?.data?.edge === edge && before.data.pinType === output.type) {
      return [before];
    }
    return [
      {
        id: edge.id,
        type: "wire",
        source: edge.from.node,
        sourceHandle: edge.from.pin,
        target: edge.to.node,
        targetHandle: edge.to.pin,
        selected: before?.selected ?? false,
        data: { edge, pinType: output.type, converts: pinsMatch(output, input) === "convert" },
      },
    ];
  });
}

/** Rebuilds the canvas from the document, keeping every element that did not change. */
export function syncFlow(): void {
  useFlowStore.setState(({ nodes, edges }) => ({
    nodes: syncNodes(nodes),
    edges: syncEdges(edges),
  }));
}

export function watchDocument(): () => void {
  syncFlow();
  return useDocStore.subscribe((state, before) => {
    if (state.doc !== before.doc) {
      syncFlow();
    }
  });
}
