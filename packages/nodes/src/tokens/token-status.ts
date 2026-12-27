import { defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { NoConfig } from "../shared/values";

export const tokenStatusNode = defineNode({
  type: "token.status",
  title: "Token Status",
  category: "tokens",
  description:
    "Where a Solana token stands with its launchpad: how much of its curve has sold, and whether it graduated to an exchange.",
  example: "Sell only after TEST has graduated.",
  inputs: { token: pin.token({ label: "Token" }) },
  outputs: {
    progress: pin.number({ label: "Progress (%)" }),
    onCurve: pin.boolean({ label: "On its curve" }),
    graduating: pin.boolean({ label: "Waiting to graduate" }),
    graduated: pin.boolean({ label: "Graduated" }),
    launchpad: pin.string({ label: "Launchpad" }),
  },
  config: NoConfig,
  sideEffect: "read",
  run: async ({ inputs: { token }, ctx }) => {
    const { launchpad, phase, progressPct } = await ctx.tokens.status(token);
    return {
      outputs: {
        progress: progressPct,
        onCurve: phase === "curve",
        graduating: phase === "graduating",
        graduated: phase === "graduated",
        launchpad,
      },
    };
  },
});
