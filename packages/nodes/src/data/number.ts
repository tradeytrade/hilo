import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";

export const numberNode = defineNode({
  type: "data.number",
  title: "Number",
  category: "data",
  description: "A number, for counts, percentages and seconds. Use Amount for money.",
  example: "4, connected to Times in Repeat N.",
  inputs: {},
  outputs: { value: pin.number({ label: "Value" }) },
  config: z.object({ value: z.number().default(0) }),
  run: ({ config }) => ({ outputs: { value: config.value } }),
});
