import { GraphCommentSchema, GraphEdgeSchema, GraphNodeSchema, type Graph } from "@hilo/graph";
import { z } from "zod";
import type { Elements, Point } from "./doc-store";
import { newId } from "./ids";

/** Clipboard format. Text, so it travels between scripts and windows. */
const FragmentSchema = z.object({
  "hilo/fragment": z.literal(1),
  nodes: z.array(GraphNodeSchema),
  edges: z.array(GraphEdgeSchema),
  comments: z.array(GraphCommentSchema).default([]),
});

/** The selected blocks and comments, with the wires between them. Undefined if none are selected. */
export function copyFragment(doc: Graph, ids: ReadonlySet<string>): string | undefined {
  const nodes = doc.nodes.filter((node) => ids.has(node.id));
  const comments = doc.comments.filter((comment) => ids.has(comment.id));
  if (nodes.length === 0 && comments.length === 0) {
    return undefined;
  }
  const edges = doc.edges.filter(({ from, to }) => ids.has(from.node) && ids.has(to.node));
  return JSON.stringify({ "hilo/fragment": 1, nodes, edges, comments });
}

export interface Pasted extends Required<Elements> {
  readonly ids: ReadonlySet<string>;
}

/**
 * Turns clipboard text into new elements with fresh IDs. With `at`, their top-left corner goes
 * there; otherwise they are shifted by `offset`. Undefined if the text is not a Hilo fragment.
 */
export function pasteFragment(
  text: string,
  place: { readonly at: Point } | { readonly offset: number },
): Pasted | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = FragmentSchema.safeParse(json);
  if (!parsed.success) {
    return undefined;
  }
  const { nodes, edges, comments } = parsed.data;
  const corners: Point[] = [
    ...nodes.map((node) => node.position),
    ...comments.map((comment) => comment.rect),
  ];
  const left = Math.min(...corners.map((corner) => corner.x));
  const top = Math.min(...corners.map((corner) => corner.y));
  const [dx, dy] =
    "at" in place ? [place.at.x - left, place.at.y - top] : [place.offset, place.offset];

  const nodeIds = new Map(nodes.map((node) => [node.id, newId("n")]));
  const newNodes = nodes.map((node) => ({
    ...node,
    id: nodeIds.get(node.id) ?? newId("n"),
    position: { x: node.position.x + dx, y: node.position.y + dy },
  }));
  const newComments = comments.map((comment) => ({
    ...comment,
    id: newId("c"),
    rect: { ...comment.rect, x: comment.rect.x + dx, y: comment.rect.y + dy },
  }));
  const newEdges = edges.flatMap((edge) => {
    const from = nodeIds.get(edge.from.node);
    const to = nodeIds.get(edge.to.node);
    return from === undefined || to === undefined
      ? []
      : [
          {
            id: newId("e"),
            from: { ...edge.from, node: from },
            to: { ...edge.to, node: to },
          },
        ];
  });
  return {
    nodes: newNodes,
    edges: newEdges,
    comments: newComments,
    ids: new Set([...newNodes, ...newComments].map(({ id }) => id)),
  };
}
