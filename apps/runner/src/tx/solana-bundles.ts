import { JITO_TIP_ACCOUNTS, MIN_TIP_LAMPORTS } from "@hilo/chain";
import {
  HiloError,
  type BundleHost,
  type BundleRequest,
  type BundleResult,
  type StepHandle,
} from "@hilo/engine";
import { originOf } from "../runs/origin";
import type { SolanaPipeline } from "./solana-pipeline";

/** The Bundle block in the runner (ADR-0023 §9). The pipeline collects, checks, signs and sends. */
export class SolanaBundles implements BundleHost {
  constructor(private readonly pipeline: SolanaPipeline) {}

  signed(runId: string, key: string): boolean {
    return this.pipeline.bundleSigned(runId, key);
  }

  begin(runId: string, key: string): void {
    this.pipeline.openBundle(runId, key);
  }

  end(runId: string, key: string): void {
    this.pipeline.closeBundle(runId, key);
  }

  send(step: StepHandle, { tip, tries, confirmations }: BundleRequest): Promise<BundleResult> {
    if (tip.raw < MIN_TIP_LAMPORTS) {
      throw new HiloError("bad-value", "The smallest tip Jito takes is 0.000001 SOL.");
    }
    // Any of them does; spreading tips over all is what Jito recommends.
    const [tipAccount] = JITO_TIP_ACCOUNTS.slice(
      Math.floor(Math.random() * JITO_TIP_ACCOUNTS.length),
    );
    if (tipAccount === undefined) {
      throw new Error("There is no tip account.");
    }
    return this.pipeline.sendBundle(
      { key: step.stepKey, tip: tip.raw, tipAccount, tries },
      originOf(step, 0, confirmations),
    );
  }
}
