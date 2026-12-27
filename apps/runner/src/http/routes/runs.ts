import { parseGraph } from "@hilo/graph";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { listRuns } from "../../db/sqlite-journal";
import { RUNNER_MODES } from "../../runs/run-manager";
import type { RunnerContext } from "../context";
import { RequestError } from "../errors";

const StartRun = z.object({
  graph: z.unknown(),
  triggerId: z.string().min(1),
  mode: z.enum(RUNNER_MODES),
});

export function runRoutes(app: FastifyInstance, ctx: RunnerContext): void {
  const { runs, db } = ctx;

  // A run with no outcome that is not running was cut off (a crash or a restart): it can resume.
  app.get("/api/v1/runs", () => ({
    runs: listRuns(db).map((run) =>
      run.status === "running" && !runs.isActive(run.id) ? { ...run, status: "interrupted" } : run,
    ),
  }));

  app.post("/api/v1/runs", (request) => {
    const body = StartRun.parse(request.body);
    const parsed = parseGraph(body.graph);
    if (!parsed.ok) {
      throw new RequestError(
        400,
        `The script is not valid: ${parsed.errors.slice(0, 3).join("; ")}`,
      );
    }
    return { runId: runs.start(parsed.graph, body.triggerId, body.mode) };
  });

  app.post<{ Params: { id: string } }>("/api/v1/runs/:id/cancel", (request) => {
    runs.cancel(request.params.id);
    return { cancelled: true };
  });
}
