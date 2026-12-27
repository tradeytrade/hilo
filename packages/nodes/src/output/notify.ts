import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { NoConfig } from "../shared/values";

export const notifyNode = defineNode({
  type: "output.notify",
  title: "Notify",
  category: "output",
  description: "Sends a message through Telegram. Simulation only logs it.",
  example: "Tell me when the weekly purchase is done.",
  inputs: { exec: pin.exec(), message: pin.string({ label: "Message" }) },
  outputs: { exec: pin.exec() },
  config: NoConfig,
  sideEffect: "external",
  run: async ({ inputs, ctx }) => {
    await ctx.notify.send(inputs.message);
    return { outputs: {} };
  },
});
