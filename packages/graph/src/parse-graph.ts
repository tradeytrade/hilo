import { z } from "zod";
import { GraphSchema, type Graph } from "./graph-schema";
import { migrateGraph } from "./migrations";

export type ParseGraphResult =
  | { readonly ok: true; readonly graph: Graph }
  | { readonly ok: false; readonly errors: readonly string[] };

function describe(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path.map(String).join(".");
    return path === "" ? issue.message : `${path}: ${issue.message}`;
  });
}

/** The only way to load a graph: migrates and validates untrusted JSON. Never throws. */
export function parseGraph(json: unknown): ParseGraphResult {
  try {
    const parsed = GraphSchema.safeParse(migrateGraph(json));
    return parsed.success
      ? { ok: true, graph: parsed.data }
      : { ok: false, errors: describe(parsed.error) };
  } catch (error) {
    if (error instanceof z.ZodError) {
      return { ok: false, errors: describe(error) };
    }
    return { ok: false, errors: [error instanceof Error ? error.message : String(error)] };
  }
}
