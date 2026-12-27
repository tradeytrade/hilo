import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";

export const stopNode = defineNode({
  type: "flow.stop",
  title: "Stop",
  category: "flow",
  description: "Ends the whole run, as a success or as a failure.",
  example: "End the run as failed when a token does not pass the safety check.",
  inputs: {
    exec: pin.exec(),
    reason: pin.string({ label: "Reason", defaultValue: "Stopped by the script." }),
  },
  outputs: {},
  config: z.object({ outcome: z.enum(["succeeded", "failed"]).default("succeeded") }),
  run: ({ inputs, config, ctx }) => {
    ctx.log(config.outcome === "failed" ? "warn" : "info", inputs.reason);
    return { outputs: {}, stop: { status: config.outcome, reason: inputs.reason } };
  },
});
