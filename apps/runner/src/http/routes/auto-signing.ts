import { VAULT_KINDS } from "@hilo/graph";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { RuleInput } from "../../policies/rule";
import { resumePolicies } from "../../policies/resume";
import type { RunnerContext } from "../context";

const Password = z.string().min(1).max(1024);
const Save = z.object({ rule: RuleInput, password: Password });
const Renew = z.object({ hours: z.number().positive(), password: Password });
const Everything = z.object({
  vault: z.enum(VAULT_KINDS),
  overrideLimits: z.boolean(),
  capUsd: z.string().trim().max(20).optional(),
  hours: z.number().positive(),
  password: Password,
});
const Ids = z.array(z.string().min(1)).max(200).default([]);
const Resume = z.object({
  vault: z.enum(VAULT_KINDS),
  schedules: Ids,
  rules: Ids,
  password: Password,
});

/**
 * The owner's rules for signing without asking (ADR-0028 §C). Whatever lets one sign takes the
 * vault's password; pausing and deleting need only a session, since stopping is always easy.
 */
export function autoSigningRoutes(app: FastifyInstance, ctx: RunnerContext): void {
  const { ruleService: service, policies, scheduler } = ctx;

  app.get("/api/v1/auto-signing", () => ({ rules: service.list() }));

  app.post("/api/v1/auto-signing/rules", (request) => {
    const { rule, password } = Save.parse(request.body);
    return service.create(rule, password);
  });

  app.put<{ Params: { id: string } }>("/api/v1/auto-signing/rules/:id", (request) => {
    const { rule, password } = Save.parse(request.body);
    return service.update(request.params.id, rule, password);
  });

  app.post<{ Params: { id: string } }>("/api/v1/auto-signing/rules/:id/renew", (request) => {
    const { hours, password } = Renew.parse(request.body);
    return service.renew(request.params.id, hours, password);
  });

  app.post<{ Params: { id: string } }>("/api/v1/auto-signing/rules/:id/pause", (request) =>
    service.pause(request.params.id),
  );

  app.delete<{ Params: { id: string } }>("/api/v1/auto-signing/rules/:id", (request) => {
    service.remove(request.params.id);
    return { deleted: true };
  });

  app.post("/api/v1/auto-signing/everything", (request) => {
    const { password, ...preset } = Everything.parse(request.body);
    return service.everything(preset, password);
  });

  /** Every rule and every schedule. */
  app.post("/api/v1/auto-signing/pause-all", () => {
    policies.pauseAll("Paused in the editor.");
    return { rules: service.list() };
  });

  /** "Review and resume": paused schedules and rules of one vault, with one password. */
  app.post("/api/v1/auto-signing/resume", async (request) => {
    const { password, ...chosen } = Resume.parse(request.body);
    await resumePolicies(
      { policies, scheduler, killSwitch: ctx.runs.killSwitch },
      chosen,
      password,
    );
    return { rules: service.list(), schedules: scheduler.list() };
  });
}
