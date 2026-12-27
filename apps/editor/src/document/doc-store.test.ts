import { beforeEach, describe, expect, it } from "vitest";
import { emptyGraph, redo, undo, useDocStore } from "./doc-store";
import { createNode, pinsOf } from "./node-types";

const at = { x: 0, y: 0 };
const store = () => useDocStore.getState();
const history = () => useDocStore.temporal.getState().pastStates.length;

function setup(...types: string[]): string[] {
  store().load(emptyGraph());
  const nodes = types.map((type) => createNode(type, at));
  store().add({ nodes });
  useDocStore.temporal.getState().clear();
  return nodes.map((node) => node.id);
}

describe("document store", () => {
  beforeEach(() => {
    store().load(emptyGraph());
  });

  it("undoes and redoes one action at a time, and forgets history on load", () => {
    store().add({ nodes: [createNode("output.log", at)] });
    store().rename("First");
    undo();
    expect(store().doc.name).toBe("Untitled script");
    undo();
    expect(store().doc.nodes).toHaveLength(0);
    redo();
    expect(store().doc.nodes).toHaveLength(1);
    store().load(emptyGraph());
    undo();
    expect(store().doc.nodes).toHaveLength(0);
  });

  it("connects compatible pins and explains refusals without a history entry", () => {
    const [run = "", log = "", number = ""] = setup("trigger.onRun", "output.log", "data.number");
    expect(store().connect({ node: run, pin: "exec" }, { node: log, pin: "exec" })).toBeUndefined();
    expect(
      store().connect({ node: number, pin: "value" }, { node: log, pin: "message" }),
    ).toBeUndefined();
    expect(store().doc.edges).toHaveLength(2);
    const before = history();
    expect(store().connect({ node: number, pin: "value" }, { node: log, pin: "exec" })).toBe(
      "Log › In takes an execution wire, but Number › Value gives a number.",
    );
    expect(history()).toBe(before);
  });

  it("replaces the wire that cannot coexist: one per exec output and data input", () => {
    const [run = "", a = "", b = "", n = "", m = ""] = setup(
      "trigger.onRun",
      "output.log",
      "output.log",
      "data.number",
      "data.number",
    );
    store().connect({ node: run, pin: "exec" }, { node: a, pin: "exec" });
    store().connect({ node: run, pin: "exec" }, { node: b, pin: "exec" });
    store().connect({ node: n, pin: "value" }, { node: a, pin: "message" });
    store().connect({ node: m, pin: "value" }, { node: a, pin: "message" });
    expect(store().doc.edges.map(({ from, to }) => [from.node, to.node])).toEqual([
      [run, b],
      [m, a],
    ]);
  });

  it("refuses loops, self-connections and circular values", () => {
    const [a = "", b = "", m = "", n = ""] = setup(
      "output.log",
      "output.log",
      "data.math",
      "data.math",
    );
    store().connect({ node: a, pin: "exec" }, { node: b, pin: "exec" });
    expect(store().connect({ node: b, pin: "exec" }, { node: a, pin: "exec" })).toMatch(
      /loop back/,
    );
    expect(store().connect({ node: a, pin: "exec" }, { node: a, pin: "exec" })).toMatch(/itself/);
    store().connect({ node: m, pin: "result" }, { node: n, pin: "a" });
    expect(store().connect({ node: n, pin: "result" }, { node: m, pin: "a" })).toMatch(
      /depend on itself/,
    );
    expect(store().connect({ node: "gone", pin: "x" }, { node: a, pin: "exec" })).toMatch(
      /no longer exists/,
    );
  });

  it("moves a wire to another pin, and back with undo", () => {
    const [run = "", a = "", b = ""] = setup("trigger.onRun", "output.log", "output.log");
    store().connect({ node: run, pin: "exec" }, { node: a, pin: "exec" });
    const [edge] = store().doc.edges;
    store().reconnect(edge!.id, { node: run, pin: "exec" }, { node: b, pin: "exec" });
    expect(store().doc.edges).toMatchObject([{ id: edge!.id, to: { node: b } }]);
    undo();
    expect(store().doc.edges).toMatchObject([{ to: { node: a } }]);
    expect(
      store().reconnect(edge!.id, { node: run, pin: "exec" }, { node: run, pin: "exec" }),
    ).toBeDefined();
  });

  it("drops wires whose pin disappears when settings change", () => {
    const [seq = "", log = ""] = setup("flow.sequence", "output.log");
    store().setConfig(seq, { outputs: 3 });
    store().connect({ node: seq, pin: "then3" }, { node: log, pin: "exec" });
    store().setConfig(seq, { outputs: 2 });
    expect(store().doc.edges).toEqual([]);
  });

  it("removes a block with its wires, as one step", () => {
    const [run = "", log = ""] = setup("trigger.onRun", "output.log");
    store().connect({ node: run, pin: "exec" }, { node: log, pin: "exec" });
    store().remove(new Set([log]));
    expect(store().doc).toMatchObject({ nodes: [{ id: run }], edges: [] });
    undo();
    expect(store().doc.edges).toHaveLength(1);
    const before = history();
    store().remove(new Set());
    expect(history()).toBe(before);
  });

  it("records a move once, and not at all when nothing moved", () => {
    const [id = ""] = setup("output.log");
    store().move(new Map([[id, at]]));
    expect(history()).toBe(0);
    store().move(new Map([[id, { x: 40, y: 20 }]]));
    expect(history()).toBe(1);
    expect(store().doc.nodes[0]?.position).toEqual({ x: 40, y: 20 });
  });

  it("splits a wire with a reroute point of the same type", () => {
    const [n = "", log = ""] = setup("data.number", "output.log");
    store().connect({ node: n, pin: "value" }, { node: log, pin: "message" });
    store().insertReroute(store().doc.edges[0]!.id, { x: 10, y: 10 });
    const reroute = store().doc.nodes[2]!;
    expect(pinsOf(reroute).inputs.in?.type).toBe("number");
    expect(store().doc.edges.map(({ from, to }) => [from.node, to.node])).toEqual([
      [n, reroute.id],
      [reroute.id, log],
    ]);
  });

  it("sets and clears literals, edits comments, and keeps names non-empty", () => {
    const [log = ""] = setup("output.log");
    store().setLiteral(log, "message", "hi");
    expect(store().doc.nodes[0]?.literals).toEqual({ message: "hi" });
    store().setLiteral(log, "message", undefined);
    expect(store().doc.nodes[0]?.literals).toEqual({});
    store().add({
      comments: [{ id: "c", rect: { x: 0, y: 0, w: 100, h: 100 }, text: "a", color: "slate" }],
    });
    store().updateComment("c", { text: "b" });
    store().move(new Map([["c", { x: 5, y: 5 }]]));
    expect(store().doc.comments).toMatchObject([{ text: "b", rect: { x: 5, y: 5, w: 100 } }]);
    store().rename("   ");
    expect(store().doc.name).toBe("Untitled script");
  });

  it("adds a block already wired as a single step", () => {
    const [run = ""] = setup("trigger.onRun");
    const log = createNode("output.log", at);
    store().addConnected(log, { node: run, pin: "exec" }, { node: log.id, pin: "exec" });
    expect(history()).toBe(1);
    undo();
    expect(store().doc).toMatchObject({ nodes: [{ id: run }], edges: [] });
  });
});
