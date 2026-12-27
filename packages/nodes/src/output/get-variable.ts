import { HiloError, defineDynamicNode } from "@hilo/engine";
import { DataPinTypeSchema } from "@hilo/graph";
import { z } from "zod";
import { dataPinOf } from "../shared/values";

export const getVariableNode = defineDynamicNode({
  type: "output.getVariable",
  title: "Get Variable",
  category: "output",
  description: "Reads a value that Set Variable remembered earlier in the run.",
  example: "Log the total spent at the end.",
  config: z.object({
    name: z.string().min(1, "Give the variable a name."),
    type: DataPinTypeSchema.default("number"),
  }),
  pins: ({ name, type }) => ({ inputs: {}, outputs: { value: dataPinOf(type, name) } }),
  run: ({ config, ctx }) => {
    const typed = ctx.vars.get(config.name);
    if (typed?.type !== config.type) {
      throw new HiloError(
        "value-unset",
        typed === undefined
          ? `The variable "${config.name}" has no value yet. Set it earlier in the script.`
          : `The variable "${config.name}" holds a ${typed.type}, not a ${config.type}.`,
      );
    }
    return { outputs: { value: typed.value } };
  },
});
