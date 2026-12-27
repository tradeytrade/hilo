import { HiloError, defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { NoConfig } from "../shared/values";

const MAX_SECONDS = 7 * 24 * 60 * 60;

export const delayNode = defineNode({
  type: "flow.delay",
  title: "Delay",
  category: "flow",
  description: "Waits before continuing, for at most 7 days. Stopping the run ends the wait.",
  example: "Wait 30 seconds between purchases.",
  inputs: { exec: pin.exec(), seconds: pin.number({ label: "Seconds", defaultValue: 30 }) },
  outputs: { exec: pin.exec() },
  config: NoConfig,
  timeoutMs: null,
  run: async ({ inputs, ctx }) => {
    if (inputs.seconds < 0 || inputs.seconds > MAX_SECONDS) {
      throw new HiloError("bad-value", "Delay must be between 0 seconds and 7 days.");
    }
    await ctx.clock.sleep(inputs.seconds * 1_000, ctx.signal);
    return { outputs: {} };
  },
});
