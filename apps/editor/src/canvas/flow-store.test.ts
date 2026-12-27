import { NodeChangeset } from "@xyflow/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { emptyGraph, undo, useDocStore } from "../document/doc-store";
import { createNode } from "../document/node-types";
import { addComment, deleteSelection, duplicateSelection, selectAll } from "./actions";
import { selectedIds, useFlowStore, watchDocument, type FlowNode } from "./flow-store";

const flow = () => useFlowStore.getState();
const doc = () => useDocStore.getState().doc;

function drag(id: string, x: number, y: number, dragging: boolean): void {
  flow().onNodesChange(
    new NodeChangeset<FlowNode>([{ id, type: "position", position: { x, y }, dragging }]),
  );
}

describe("flow store", () => {
  let stop: () => void;
  const a = createNode("output.log", { x: 0, y: 0 });
  const b = createNode("output.log", { x: 300, y: 0 });

  beforeEach(() => {
    stop = watchDocument();
    useDocStore.getState().load({ ...emptyGraph(), nodes: [a, b] });
    useDocStore.temporal.getState().clear();
  });
  afterEach(() => {
    stop();
  });

  it("keeps unchanged elements identical, so only what changed re-renders", () => {
    const [, before] = flow().nodes;
    useDocStore.getState().setLiteral(a.id, "message", "x");
    expect(flow().nodes[1]).toBe(before);
    expect(flow().nodes[0]?.data).not.toBe(before?.data);
  });

  it("moves freely while dragging and records one undo step at the end", () => {
    drag(a.id, 10, 0, true);
    drag(a.id, 40, 20, true);
    expect(doc().nodes[0]?.position).toEqual({ x: 0, y: 0 });
    drag(a.id, 40, 20, false);
    expect(doc().nodes[0]?.position).toEqual({ x: 40, y: 20 });
    expect(useDocStore.temporal.getState().pastStates).toHaveLength(1);
    undo();
    expect(flow().nodes[0]?.position).toEqual({ x: 0, y: 0 });
  });

  it("carries the contents of a comment frame, as one undo step", () => {
    useDocStore.getState().add({
      comments: [{ id: "c", rect: { x: -20, y: -20, w: 200, h: 200 }, text: "", color: "slate" }],
    });
    const frame = flow().nodes.find((node) => node.id === "c")!;
    flow().beginDrag(frame);
    drag("c", 80, 80, true);
    drag("c", 80, 80, false);
    expect(doc().comments[0]?.rect).toMatchObject({ x: 80, y: 80 });
    expect(doc().nodes.map((node) => node.position)).toEqual([
      { x: 100, y: 100 },
      { x: 300, y: 0 },
    ]);
    undo();
    expect(doc().nodes[0]?.position).toEqual({ x: 0, y: 0 });
  });

  it("selects, duplicates, deletes and frames", () => {
    useDocStore.getState().connect({ node: a.id, pin: "exec" }, { node: b.id, pin: "exec" });
    const [edge] = flow().edges;
    flow().selectEdge(edge!.id, true);
    expect([...selectedIds()]).toEqual([edge!.id]);
    selectAll();
    expect(selectedIds().size).toBe(3);
    duplicateSelection();
    expect(doc().nodes).toHaveLength(4);
    expect(doc().edges).toHaveLength(2);
    expect(selectedIds().size).toBe(2);
    addComment({ x: 0, y: 0 });
    expect(doc().comments[0]?.rect).toMatchObject({ x: 0, y: -20 });
    deleteSelection();
    expect(doc().comments).toHaveLength(0);
  });
});
