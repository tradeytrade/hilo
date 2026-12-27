import { defineDynamicNode } from "@hilo/engine";
import { PinTypeSchema, pin } from "@hilo/graph";
import { z } from "zod";
import { dataPinOf } from "../shared/values";

export const rerouteNode = defineDynamicNode({
  type: "core.reroute",
  title: "Reroute",
  category: "flow",
  description: "A point that bends a wire. It passes its input on unchanged.",
  example: "Route a long wire around other blocks.",
  config: z.object({ type: PinTypeSchema.default("exec") }),
  pins: ({ type }) =>
    type === "exec"
      ? { inputs: { in: pin.exec() }, outputs: { out: pin.exec() } }
      : { inputs: { in: dataPinOf(type, "In") }, outputs: { out: dataPinOf(type, "Out") } },
  run: ({ inputs, config }) =>
    config.type === "exec" ? { outputs: {}, next: "out" } : { outputs: { out: inputs.in } },
});
