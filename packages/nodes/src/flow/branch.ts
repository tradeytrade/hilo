import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { NoConfig } from "../shared/values";

export const branchNode = defineNode({
  type: "flow.branch",
  title: "Branch",
  category: "flow",
  description: "Continues through Then when the condition is true, otherwise through Else.",
  example: "Only buy when Compare says the balance is above 10 USDC.",
  inputs: { exec: pin.exec(), condition: pin.boolean({ label: "Condition" }) },
  outputs: { then: pin.exec({ label: "Then" }), else: pin.exec({ label: "Else" }) },
  config: NoConfig,
  run: ({ inputs }) => ({ outputs: {}, next: inputs.condition ? "then" : "else" }),
});
