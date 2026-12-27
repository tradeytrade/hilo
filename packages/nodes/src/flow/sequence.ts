import { defineDynamicNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";

export const sequenceNode = defineDynamicNode({
  type: "flow.sequence",
  title: "Sequence",
  category: "flow",
  description: "Runs several chains one after another, each to its end.",
  example: "Buy a token in the first chain, then send a notification in the second.",
  config: z.object({ outputs: z.number().int().min(2).max(10).default(2) }),
  flow: { kind: "all" },
  pins: ({ outputs }) => ({
    inputs: { exec: pin.exec() },
    outputs: Object.fromEntries(
      Array.from({ length: outputs }, (_, i) => {
        const n = String(i + 1);
        return [`then${n}`, pin.exec({ label: `Then ${n}` })];
      }),
    ),
  }),
  run: () => ({ outputs: {} }),
});
