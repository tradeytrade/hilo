import { GraphSchema, type Graph } from "@hilo/graph";

export function emptyTestGraph(id: string, name = id.charAt(0).toUpperCase() + id.slice(1)): Graph {
  return GraphSchema.parse({ schemaVersion: 1, id, name, settings: {}, nodes: [], edges: [] });
}
