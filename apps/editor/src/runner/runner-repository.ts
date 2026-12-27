import { parseGraph } from "@hilo/graph";
import type { ScriptRepository } from "../persistence/script-repository";
import { runnerFetch } from "./client";

/** Scripts saved in the runner's database, so runs and schedules can use them. */
export function createRunnerRepository(): ScriptRepository {
  return {
    list: async () =>
      (
        await runnerFetch<{ scripts: { id: string; name: string; updatedAt: number }[] }>(
          "/api/v1/scripts",
        )
      ).scripts,
    load: async (id) => {
      try {
        const parsed = parseGraph(await runnerFetch(`/api/v1/scripts/${encodeURIComponent(id)}`));
        return parsed.ok ? parsed.graph : undefined;
      } catch {
        return undefined;
      }
    },
    save: async (graph) => {
      await runnerFetch(`/api/v1/scripts/${encodeURIComponent(graph.id)}`, {
        method: "PUT",
        body: graph,
      });
    },
  };
}
