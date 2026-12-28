import type { KillSwitch } from "@hilo/engine";
import type { VaultKind } from "@hilo/graph";
import { RequestError } from "../http/errors";
import type { Scheduler } from "../schedules/scheduler";
import { PolicyError, type Policies } from "./policies";

export interface ToResume {
  readonly vault: VaultKind;
  /** Schedules, by their own ID. */
  readonly schedules: readonly string[];
  readonly rules: readonly string[];
}

/**
 * "Review and resume" (ADR-0028 §C4): goes on with paused schedules and rules of one vault, with its
 * password. All of them or none; each keeps its expiry and what it spent.
 */
export async function resumePolicies(
  o: {
    readonly policies: Policies;
    readonly scheduler: Scheduler;
    readonly killSwitch: KillSwitch;
  },
  { vault, schedules, rules }: ToResume,
  password: string,
): Promise<void> {
  const refuseWhileKilled = (): void => {
    if (o.killSwitch.tripped) {
      throw new RequestError(409, "The kill switch is on. Reset it first, then resume.");
    }
  };
  refuseWhileKilled();
  const grants = o.scheduler.grantsToResume(schedules);
  const ids = [...new Set([...grants, ...rules])];
  if (ids.length === 0) {
    throw new RequestError(400, "Choose what to resume.");
  }
  try {
    await o.policies.resume(vault, ids, password);
  } catch (error) {
    throw error instanceof PolicyError ? new RequestError(409, error.message) : error;
  }
  if (o.killSwitch.tripped) {
    // Pressed while the password was being checked.
    for (const id of ids) {
      o.policies.pause(id, "The kill switch is on.");
    }
    refuseWhileKilled();
  }
  o.scheduler.resumed(grants);
}
