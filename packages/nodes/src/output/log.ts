import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";

export const logNode = defineNode({
  type: "output.log",
  title: "Log",
  category: "output",
  description: "Writes a message to the console.",
  example: "Connect Received from Buy Token to log how much you got.",
  inputs: { exec: pin.exec(), message: pin.string({ label: "Message" }) },
  outputs: { exec: pin.exec() },
  config: z.object({ level: z.enum(["debug", "info", "warn", "error"]).default("info") }),
  run: ({ inputs, config, ctx }) => {
    ctx.log(config.level, inputs.message);
    return { outputs: {} };
  },
});
