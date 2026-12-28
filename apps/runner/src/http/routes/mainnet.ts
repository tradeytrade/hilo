import type { KeystoreStatus } from "../../keystore/keystore";
import type { LimitPreset } from "../../tx/mainnet-limits";
import type { RunnerContext } from "../context";

/** What the editor knows about mainnet, in the session and after each change. */
export interface MainnetView {
  readonly mainnetKeystore: KeystoreStatus;
  readonly mainnetLimits: LimitPreset;
}

export function mainnetView({ vaults, limits }: RunnerContext): MainnetView {
  return { mainnetKeystore: vaults.mainnet.status(), mainnetLimits: limits.preset };
}

export function publishMainnet(ctx: RunnerContext): MainnetView {
  const view = mainnetView(ctx);
  ctx.hub.broadcast({ type: "mainnet", ...view });
  return view;
}
