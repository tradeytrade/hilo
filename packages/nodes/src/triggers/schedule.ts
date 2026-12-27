import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";
import { CronSchema } from "../shared/cron";

export const scheduleNode = defineNode({
  type: "trigger.schedule",
  title: "Schedule",
  category: "triggers",
  description: "Starts the script at fixed times, given as a five-part cron schedule.",
  example: "Every Monday at 09:00: `0 9 * * 1`.",
  inputs: {},
  outputs: { exec: pin.exec() },
  config: z.object({
    cron: CronSchema.default("0 9 * * 1"),
    timezone: z.string().min(1).default("UTC"),
  }),
  run: () => ({ outputs: {} }),
});
