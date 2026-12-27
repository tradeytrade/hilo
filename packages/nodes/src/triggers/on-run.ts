import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { NoConfig } from "../shared/values";

export const onRunNode = defineNode({
  type: "trigger.onRun",
  title: "On Run",
  category: "triggers",
  description: "Starts the script when you press Run or Simulate.",
  example: "Connect it to the first block of a script you start by hand.",
  inputs: {},
  outputs: { exec: pin.exec() },
  config: NoConfig,
  run: () => ({ outputs: {} }),
});
