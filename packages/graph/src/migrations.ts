import { z } from "zod";
import { CURRENT_SCHEMA_VERSION } from "./schema-version";

type Migration = (graph: Record<string, unknown>) => Record<string, unknown>;

const V0EdgeSchema = z.object({
  id: z.string(),
  source: z.string(),
  sourcePin: z.string(),
  target: z.string(),
  targetPin: z.string(),
});

/**
 * v0 (pre-release drafts) used flat React Flow style edges and had no `settings`.
 * v1 uses `{ from: { node, pin }, to: { node, pin } }`.
 */
const v0ToV1: Migration = (graph) => {
  const edges = z.array(V0EdgeSchema).parse(graph.edges ?? []);
  return {
    ...graph,
    schemaVersion: 1,
    settings: graph.settings ?? {},
    edges: edges.map((edge) => ({
      id: edge.id,
      from: { node: edge.source, pin: edge.sourcePin },
      to: { node: edge.target, pin: edge.targetPin },
    })),
  };
};

/** `MIGRATIONS[n]` upgrades version n to n + 1. */
const MIGRATIONS: readonly Migration[] = [v0ToV1];

/** Upgrades raw graph JSON to the current schema version. Throws a readable error if it cannot. */
export function migrateGraph(json: unknown): Record<string, unknown> {
  const parsed = z.record(z.string(), z.unknown()).safeParse(json);
  if (!parsed.success) {
    throw new Error("This file is not a Hilo script: expected a JSON object.");
  }
  let graph = parsed.data;
  const version = z.number().int().min(0).safeParse(graph.schemaVersion);
  if (!version.success) {
    throw new Error("This file is not a Hilo script: schemaVersion is missing or invalid.");
  }
  if (version.data > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `This script uses format version ${String(version.data)}, but this Hilo only reads up to ` +
        `${String(CURRENT_SCHEMA_VERSION)}. Update Hilo to open it.`,
    );
  }
  for (const migrate of MIGRATIONS.slice(version.data)) {
    graph = migrate(graph);
  }
  return graph;
}
