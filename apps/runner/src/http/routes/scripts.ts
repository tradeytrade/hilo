import { parseGraph } from "@hilo/graph";
import type { FastifyInstance } from "fastify";
import type { RunnerContext } from "../context";
import { RequestError } from "../errors";

export function scriptRoutes(app: FastifyInstance, ctx: RunnerContext): void {
  const { scripts } = ctx;

  app.get("/api/v1/scripts", () => ({ scripts: scripts.list() }));

  app.get<{ Params: { id: string } }>("/api/v1/scripts/:id", (request) => {
    const graph = scripts.get(request.params.id);
    if (graph === undefined) {
      throw new RequestError(404, "That script does not exist or is damaged.");
    }
    return graph;
  });

  app.put<{ Params: { id: string } }>("/api/v1/scripts/:id", (request) => {
    const parsed = parseGraph(request.body);
    if (!parsed.ok) {
      throw new RequestError(
        400,
        `The script is not valid: ${parsed.errors.slice(0, 3).join("; ")}`,
      );
    }
    if (parsed.graph.id !== request.params.id) {
      throw new RequestError(400, "The script ID does not match the address it was sent to.");
    }
    scripts.save(parsed.graph);
    return { saved: true };
  });

  app.delete<{ Params: { id: string } }>("/api/v1/scripts/:id", (request) => {
    scripts.delete(request.params.id);
    return { deleted: true };
  });
}
