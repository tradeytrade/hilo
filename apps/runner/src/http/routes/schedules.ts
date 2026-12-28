import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { parseGraph } from "@hilo/graph";
import { behaviorHash } from "../../schedules/graph-hash";
import { GrantRequest } from "../../schedules/scheduler";
import { RequestError } from "../errors";
import type { RunnerContext } from "../context";

const Password = z.string().min(1).max(1024);
/** The script as the editor shows it: the password approves that one (review R1). */
const Shown = z.unknown();
const Create = z.object({
  scriptId: z.string().min(1),
  triggerId: z.string().min(1),
  grant: GrantRequest,
  password: Password,
  graph: Shown,
});
const Resume = z.object({ ids: z.array(z.string().min(1)).min(1).max(100), password: Password });
const Renew = z.object({ password: Password, grant: GrantRequest.optional(), graph: Shown });

/** The behavior hash of the script the editor sent. */
function shownHash(graph: unknown): string {
  const parsed = parseGraph(graph);
  if (!parsed.ok) {
    throw new RequestError(400, "Send the script you are looking at with the request.");
  }
  return behaviorHash(parsed.graph);
}

/**
 * Schedules and their grants (ADR-0019). Creating, resuming or renewing one needs the vault password: it
 * lets the runner sign that script's transactions, within the grant, while nobody is there.
 * Pausing and deleting need only a session: stopping is always easy.
 */
export function scheduleRoutes(app: FastifyInstance, ctx: RunnerContext): void {
  const { scheduler } = ctx;

  app.get("/api/v1/schedules", () => ({ schedules: scheduler.list() }));

  app.post("/api/v1/schedules", async (request) => {
    const body = Create.parse(request.body);
    return scheduler.create(
      body.scriptId,
      body.triggerId,
      body.grant,
      body.password,
      shownHash(body.graph),
    );
  });

  app.post("/api/v1/schedules/resume", async (request) => {
    const { ids, password } = Resume.parse(request.body);
    return { schedules: await scheduler.resume(ids, password) };
  });

  app.post<{ Params: { id: string } }>("/api/v1/schedules/:id/renew", async (request) => {
    const body = Renew.parse(request.body);
    return scheduler.renew(request.params.id, body.password, shownHash(body.graph), body.grant);
  });

  app.post<{ Params: { id: string } }>("/api/v1/schedules/:id/pause", (request) =>
    scheduler.pause(request.params.id),
  );

  app.delete<{ Params: { id: string } }>("/api/v1/schedules/:id", (request) => {
    scheduler.remove(request.params.id);
    return { deleted: true };
  });
}
