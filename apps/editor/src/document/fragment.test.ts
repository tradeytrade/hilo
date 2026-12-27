import { weeklyDca } from "@hilo/nodes";
import { describe, expect, it } from "vitest";
import { copyFragment, pasteFragment } from "./fragment";
import { createNode, defaultConfig, titleOf } from "./node-types";
import { nodeRegistry } from "@hilo/nodes";

const ALL = new Set(weeklyDca.nodes.map((node) => node.id));

describe("clipboard fragments", () => {
  it("copies selected blocks with the wires between them, and nothing else", () => {
    const text = copyFragment(weeklyDca, new Set(["schedule", "repeat", "main"])) ?? "";
    const pasted = pasteFragment(text, { offset: 40 })!;
    expect(pasted.nodes).toHaveLength(3);
    expect(pasted.edges).toHaveLength(1);
    expect(pasted.nodes[0]?.position).toEqual({ x: 40, y: 40 });
  });

  it("gives everything new IDs and keeps wires pointing at the copies", () => {
    const pasted = pasteFragment(copyFragment(weeklyDca, ALL) ?? "", { at: { x: 1000, y: 500 } })!;
    const ids = new Set(pasted.nodes.map((node) => node.id));
    expect([...ids].some((id) => ALL.has(id))).toBe(false);
    expect(pasted.edges).toHaveLength(weeklyDca.edges.length);
    expect(pasted.edges.every(({ from, to }) => ids.has(from.node) && ids.has(to.node))).toBe(true);
    expect(Math.min(...pasted.nodes.map((node) => node.position.x))).toBe(1000);
    expect(Math.min(...pasted.nodes.map((node) => node.position.y))).toBe(500);
  });

  it("copies nothing from an empty selection", () => {
    expect(copyFragment(weeklyDca, new Set())).toBeUndefined();
  });

  it.each(["", "hello", "{}", "[1]", '{"hilo/fragment":1,"nodes":[{"id":1}],"edges":[]}'])(
    "ignores clipboard text %j",
    (text) => {
      expect(pasteFragment(text, { offset: 0 })).toBeUndefined();
    },
  );
});

describe("new blocks", () => {
  it.each(nodeRegistry.all().map((node) => node.type))("%s starts with valid settings", (type) => {
    const definition = nodeRegistry.get(type)!;
    expect(definition.config.safeParse(defaultConfig(definition)).success).toBe(true);
    expect(titleOf(createNode(type, { x: 0, y: 0 }))).toBe(definition.title);
  });

  it("rejects unknown types", () => {
    expect(() => createNode("nope", { x: 0, y: 0 })).toThrow(/Unknown block type/);
  });
});
