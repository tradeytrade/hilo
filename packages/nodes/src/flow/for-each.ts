import { defineDynamicNode } from "@hilo/engine";
import { ITEM_PIN_TYPES, listOf, pin, type LoopSettings, type TypedValue } from "@hilo/graph";
import { z } from "zod";
import { hint } from "../shared/hints";
import { dataPinOf } from "../shared/values";

export const MAX_AT_ONCE = 10;

const ForEachConfig = z.object({
  type: z.enum(ITEM_PIN_TYPES).default("wallet"),
  run: z.enum(["one by one", "in parallel"]).default("one by one"),
  atOnce: z
    .number()
    .int("At once must be a whole number.")
    .min(2, "Run at least 2 at once, or choose one by one.")
    .max(MAX_AT_ONCE, `At most ${String(MAX_AT_ONCE)} items can run at once.`)
    .default(3)
    .meta(hint({ when: { run: ["in parallel"] } })),
  onFailure: z.enum(["stop", "continue"]).default("stop"),
});

export const forEachNode = defineDynamicNode({
  type: "flow.forEach",
  title: "For Each",
  category: "flow",
  description:
    "Runs the Each chain once per item of a list, then Completed. Items run one by one, or several at once; each parallel item keeps its own values.",
  example: "Send a payment to every address of a list, and go on if one fails.",
  config: ForEachConfig,
  pins: ({ type }) => ({
    inputs: {
      exec: pin.exec(),
      list: { type: listOf(type), label: "List", accepts: [], optional: false },
    },
    outputs: {
      each: pin.exec({ label: "Each" }),
      item: { ...dataPinOf(type, "Item"), optional: true },
      index: pin.number({ label: "Index" }),
      completed: pin.exec({ label: "Completed" }),
      succeeded: pin.number({ label: "Succeeded", optional: true }),
      failed: pin.number({ label: "Failed", optional: true }),
    },
  }),
  flow: {
    kind: "loop",
    body: "each",
    completed: "completed",
    counts: { succeeded: "succeeded", failed: "failed" },
    settings: (config): LoopSettings => {
      const { run, atOnce, onFailure } = ForEachConfig.parse(config);
      return { atOnce: run === "in parallel" ? atOnce : 1, onFailure };
    },
  },
  run: ({ inputs }) => {
    const items = inputs.list as readonly TypedValue["value"][];
    return {
      outputs: { index: items.length },
      iterations: items.map((item, index) => ({ item, index })),
    };
  },
});
