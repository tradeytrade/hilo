import type { Graph } from "@hilo/graph";
import { createHash } from "node:crypto";

/** JSON with sorted keys, so the same graph always gives the same text. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, inner]) => inner !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${canonical(inner)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * What a schedule grant pins (ADR-0019): everything that changes what the script does, and
 * nothing that only changes how it looks. Moving a block or editing a comment keeps the grant;
 * changing a value, a wire, a block or a setting voids it.
 */
export function behaviorHash(graph: Graph): string {
  const behavior = {
    schemaVersion: graph.schemaVersion,
    id: graph.id,
    settings: graph.settings,
    variables: graph.variables,
    nodes: [...graph.nodes]
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map(({ id, type, config, literals }) => ({ id, type, config, literals })),
    edges: graph.edges.map(({ from, to }) => canonical({ from, to })).sort(),
  };
  return createHash("sha256").update(canonical(behavior)).digest("hex");
}
