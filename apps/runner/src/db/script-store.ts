import { parseGraph, type Graph } from "@hilo/graph";
import { desc, eq } from "drizzle-orm";
import type { HiloDatabase } from "./database";
import { scripts } from "./schema";

export interface ScriptSummary {
  readonly id: string;
  readonly name: string;
  readonly updatedAt: number;
}

export class ScriptStore {
  constructor(private readonly db: HiloDatabase) {}

  list(): ScriptSummary[] {
    return this.db
      .select({ id: scripts.id, name: scripts.name, updatedAt: scripts.updatedAt })
      .from(scripts)
      .orderBy(desc(scripts.updatedAt))
      .all();
  }

  /** Undefined if missing or no longer a valid script. */
  get(id: string): Graph | undefined {
    const row = this.db.select().from(scripts).where(eq(scripts.id, id)).get();
    if (row === undefined) {
      return undefined;
    }
    let json: unknown;
    try {
      json = JSON.parse(row.graph);
    } catch {
      return undefined;
    }
    const parsed = parseGraph(json);
    return parsed.ok ? parsed.graph : undefined;
  }

  save(graph: Graph, now = Date.now()): void {
    const row = { name: graph.name, graph: JSON.stringify(graph), updatedAt: now };
    this.db
      .insert(scripts)
      .values({ id: graph.id, ...row })
      .onConflictDoUpdate({ target: scripts.id, set: row })
      .run();
  }

  delete(id: string): void {
    this.db.delete(scripts).where(eq(scripts.id, id)).run();
  }
}
