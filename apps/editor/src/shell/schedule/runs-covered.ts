import type { GraphNode } from "@hilo/graph";
import { CronSchedule, nodeRegistry } from "@hilo/nodes";

const MOST = 100;

export interface RunsCovered {
  readonly count: number;
  /** There are more than were counted. */
  readonly more: boolean;
  readonly last: number | undefined;
  /** The first run from now, covered or not. */
  readonly next: number;
}

/** How many runs of a Schedule block fall within the next hours. Undefined for other triggers. */
export function runsCovered(
  trigger: GraphNode | undefined,
  now: number,
  hours: number,
): RunsCovered | undefined {
  if (trigger?.type !== "trigger.schedule") {
    return undefined;
  }
  const config = nodeRegistry.get(trigger.type)?.config.safeParse(trigger.config);
  const { cron, timezone } = (config?.data ?? {}) as { cron?: unknown; timezone?: unknown };
  if (typeof cron !== "string" || typeof timezone !== "string") {
    return undefined;
  }
  let times: number[];
  try {
    times = new CronSchedule(cron, timezone).next(now, MOST + 1, 400);
  } catch {
    return undefined;
  }
  const [next] = times;
  if (next === undefined) {
    return undefined;
  }
  const covered = times.filter((time) => time < now + hours * 3_600_000);
  const more = covered.length > MOST;
  return {
    count: Math.min(covered.length, MOST),
    more,
    last: more ? undefined : covered.at(-1),
    next,
  };
}
