import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { KeystoreStatus } from "../../keystore/keystore";
import type { LimitPreset } from "../../tx/mainnet-limits";
import type { RunnerContext } from "../context";
import { RequestError } from "../errors";

const Change = z.object({ enabled: z.boolean() });

/** What the editor knows about mainnet, in the session and after each change. */
export interface MainnetView {
  readonly mainnetEnabled: boolean;
  /** The notice about real money was shown before. */
  readonly mainnetNoticeSeen: boolean;
  /** Null while mainnet is off. */
  readonly mainnetKeystore: KeystoreStatus | null;
  readonly mainnetLimits: LimitPreset;
}

export function mainnetView({ mainnet, vaults, limits }: RunnerContext): MainnetView {
  return {
    mainnetEnabled: mainnet.isOn(),
    mainnetNoticeSeen: mainnet.seen,
    mainnetKeystore: vaults.mainnet?.status() ?? null,
    mainnetLimits: limits.preset,
  };
}

export function publishMainnet(ctx: RunnerContext): MainnetView {
  const view = mainnetView(ctx);
  ctx.hub.broadcast({ type: "mainnet", ...view });
  return view;
}

/** Turns mainnet on and off (Settings). Turning it off locks its vault first. */
export function mainnetRoutes(app: FastifyInstance, ctx: RunnerContext): void {
  app.put("/api/v1/mainnet", (request) => {
    const { enabled } = Change.parse(request.body);
    if (!enabled && ctx.runs.activeIn("mainnet") > 0) {
      throw new RequestError(
        409,
        "A script is running on mainnet. Stop it before you turn it off.",
      );
    }
    if (!enabled) {
      ctx.vaults.mainnet?.lock();
    }
    ctx.mainnet.set(enabled);
    return publishMainnet(ctx);
  });
}
