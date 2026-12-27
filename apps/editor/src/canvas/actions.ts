import type { ReactFlowInstance } from "@xyflow/react";
import { useDocStore, type Point } from "../document/doc-store";
import { copyFragment, pasteFragment } from "../document/fragment";
import { newId } from "../document/ids";
import { createNode } from "../document/node-types";
import { firstScriptWallet } from "../runner/use-wallets";
import { selectedIds, useFlowStore, type FlowNode, type WireEdge } from "./flow-store";

export type Flow = ReactFlowInstance<FlowNode, WireEdge>;

export const GRID = 20;

/** Leaves room for the minimap and the zoom buttons. */
export const FIT = {
  maxZoom: 1.25,
  padding: { top: "24px", right: "24px", left: "24px", bottom: "108px" },
} as const;

export function snap({ x, y }: Point): Point {
  return { x: Math.round(x / GRID) * GRID, y: Math.round(y / GRID) * GRID };
}

/** Adds a block and selects it. Returns its ID. */
export function addBlock(type: string, at: Point): string {
  const node = createNode(type, snap(at), firstScriptWallet());
  useDocStore.getState().add({ nodes: [node] });
  useFlowStore.getState().select(new Set([node.id]));
  return node.id;
}

/** The middle of the visible canvas, in canvas coordinates. */
export function viewCenter(flow: Flow): Point {
  const box = document.querySelector(".react-flow")?.getBoundingClientRect();
  return box === undefined
    ? { x: 0, y: 0 }
    : flow.screenToFlowPosition({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
}

export function deleteSelection(): void {
  useDocStore.getState().remove(selectedIds());
}

export function selectAll(): void {
  const { nodes, edges, select } = useFlowStore.getState();
  select(new Set([...nodes, ...edges].map(({ id }) => id)));
}

/** Fits the selected blocks in view, or all of them. */
export function frameSelection(flow: Flow): void {
  const nodes = useFlowStore.getState().nodes.filter((node) => node.selected === true);
  void flow.fitView({ ...FIT, ...(nodes.length === 0 ? {} : { nodes }), duration: 200 });
}

export function selectionText(): string | undefined {
  return copyFragment(useDocStore.getState().doc, selectedIds());
}

/** Adds clipboard text to the script. False if it is not a Hilo fragment. */
export function pasteText(text: string, place: Parameters<typeof pasteFragment>[1]): boolean {
  const pasted = pasteFragment(text, place);
  if (pasted === undefined) {
    return false;
  }
  useDocStore.getState().add(pasted);
  useFlowStore.getState().select(pasted.ids);
  return true;
}

export function duplicateSelection(): void {
  const text = selectionText();
  if (text !== undefined) {
    pasteText(text, { offset: 2 * GRID });
  }
}

/** Adds a comment frame around the selection, or an empty one at the given point. */
export function addComment(at: Point): void {
  const chosen = useFlowStore.getState().nodes.filter((node) => node.selected === true);
  const margin = 2 * GRID;
  const left = Math.min(...chosen.map((node) => node.position.x));
  const top = Math.min(...chosen.map((node) => node.position.y));
  const right = Math.max(...chosen.map((n) => n.position.x + (n.measured?.width ?? 200)));
  const bottom = Math.max(...chosen.map((n) => n.position.y + (n.measured?.height ?? 120)));
  const rect =
    chosen.length === 0
      ? { ...snap(at), w: 300, h: 200 }
      : {
          x: left - margin,
          y: top - margin - GRID,
          w: right - left + 2 * margin,
          h: bottom - top + 2 * margin + GRID,
        };
  const id = newId("c");
  useDocStore.getState().add({ comments: [{ id, rect, text: "Comment", color: "slate" }] });
  useFlowStore.getState().select(new Set([id]));
}
