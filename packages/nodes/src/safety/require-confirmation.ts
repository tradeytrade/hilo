import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { NoConfig } from "../shared/values";

export const requireConfirmationNode = defineNode({
  type: "safety.requireConfirmation",
  title: "Require Confirmation",
  category: "safety",
  description: "Asks you before continuing. Simulation approves automatically.",
  example: "Ask before selling everything.",
  inputs: {
    exec: pin.exec(),
    message: pin.string({ label: "Message", defaultValue: "Continue with this script?" }),
  },
  outputs: { approved: pin.exec({ label: "Approved" }), rejected: pin.exec({ label: "Rejected" }) },
  config: NoConfig,
  run: async ({ inputs, ctx }) => {
    const approved = await ctx.confirm.request({ title: inputs.message, details: {} });
    return { outputs: {}, next: approved ? "approved" : "rejected" };
  },
});
