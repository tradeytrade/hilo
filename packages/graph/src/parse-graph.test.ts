import { describe, expect, it } from "vitest";
import { parseGraph } from "./parse-graph";

const V1 = {
  schemaVersion: 1,
  id: "scr_1",
  name: "Demo",
  settings: {},
  nodes: [{ id: "a", type: "trigger.onRun", position: { x: 0, y: 0 } }],
  edges: [{ id: "e", from: { node: "a", pin: "exec" }, to: { node: "b", pin: "exec" } }],
};

/** Fixture: a draft saved before the format was released. */
const V0 = {
  schemaVersion: 0,
  id: "scr_1",
  name: "Demo",
  nodes: V1.nodes,
  edges: [{ id: "e", source: "a", sourcePin: "exec", target: "b", targetPin: "exec" }],
};

function errorsOf(json: unknown): string {
  const result = parseGraph(json);
  return result.ok ? "" : result.errors.join("\n");
}

describe("parseGraph", () => {
  it("applies defaults", () => {
    const result = parseGraph(V1);
    expect(result).toMatchObject({
      ok: true,
      graph: {
        settings: { requireConfirmation: true, chainDefault: "base-sepolia" },
        nodes: [{ config: {}, literals: {} }],
        comments: [],
        variables: [],
      },
    });
  });

  it("migrates v0 to exactly the same graph as v1", () => {
    expect(parseGraph(V0)).toEqual(parseGraph(V1));
  });

  it("round-trips its own output", () => {
    const first = parseGraph(V1);
    expect(first.ok && parseGraph(JSON.parse(JSON.stringify(first.graph)))).toEqual(first);
  });

  it("explains what is wrong", () => {
    expect(errorsOf(null)).toMatch(/not a Hilo script/);
    expect(errorsOf([])).toMatch(/not a Hilo script/);
    expect(errorsOf({})).toMatch(/schemaVersion is missing/);
    expect(errorsOf({ ...V1, schemaVersion: 99 })).toMatch(/Update Hilo/);
    expect(errorsOf({ ...V1, name: "" })).toMatch(/^name:/);
    expect(errorsOf({ ...V0, edges: [{ id: "e" }] })).toMatch(/source/);
    expect(errorsOf({ ...V1, nodes: [{ id: "a" }] })).toMatch(/nodes\.0\.type/);
  });

  it("rejects values that are not JSON", () => {
    const nodes = [{ ...V1.nodes[0], config: { run: () => 1 } }];
    expect(parseGraph({ ...V1, nodes }).ok).toBe(false);
  });
});
