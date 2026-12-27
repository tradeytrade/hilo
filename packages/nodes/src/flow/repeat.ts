import { HiloError, defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { NoConfig } from "../shared/values";

export const MAX_REPEAT = 1_000;

export const repeatNode = defineNode({
  type: "flow.repeat",
  title: "Repeat N",
  category: "flow",
  description:
    "Runs the Each chain a number of times, then Completed. Index counts from 0; after Completed it is the number of repetitions.",
  example: "Split one purchase into 4 smaller ones.",
  inputs: { exec: pin.exec(), count: pin.number({ label: "Times", defaultValue: 1 }) },
  outputs: {
    each: pin.exec({ label: "Each" }),
    completed: pin.exec({ label: "Completed" }),
    index: pin.number({ label: "Index" }),
  },
  config: NoConfig,
  flow: { kind: "loop", body: "each", completed: "completed" },
  run: ({ inputs: { count } }) => {
    if (!Number.isInteger(count) || count < 0 || count > MAX_REPEAT) {
      throw new HiloError(
        "bad-value",
        `Repeat N needs a whole number from 0 to ${String(MAX_REPEAT)}, got ${String(count)}.`,
      );
    }
    return {
      outputs: { index: count },
      iterations: Array.from({ length: count }, (_, index) => ({ index })),
    };
  },
});
