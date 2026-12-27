import { defineDynamicNode } from "@hilo/engine";
import { DataPinTypeSchema, pin, type TypedValue } from "@hilo/graph";
import { z } from "zod";
import { dataPinOf } from "../shared/values";

export const setVariableNode = defineDynamicNode({
  type: "output.setVariable",
  title: "Set Variable",
  category: "output",
  description: "Remembers a value for later blocks of the same run.",
  example: "Keep the total spent so far.",
  setsVariables: true,
  config: z.object({
    name: z.string().min(1, "Give the variable a name."),
    type: DataPinTypeSchema.default("number"),
  }),
  pins: ({ name, type }) => ({
    inputs: { exec: pin.exec(), value: dataPinOf(type, name) },
    outputs: { exec: pin.exec() },
  }),
  run: ({ inputs, config, ctx }) => {
    // The engine checked the value against the pin, whose type is config.type.
    ctx.vars.set(config.name, { type: config.type, value: inputs.value } as TypedValue);
    return { outputs: {} };
  },
});
