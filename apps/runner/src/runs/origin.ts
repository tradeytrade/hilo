import type { StepHandle } from "@hilo/engine";
import type { TxHash } from "@hilo/graph";
import type { Origin } from "../tx/pipeline";
import type { TxRow } from "../tx/tx-store";

/**
 * Who a transaction belongs to: the step, and its position `seq` among the step's transactions, so
 * a resume finds it. Its progress becomes events of the step.
 */
export function originOf(step: StepHandle, seq: number, confirmations: number): Origin {
  const hash = (tx: TxRow): TxHash =>
    tx.family === "solana"
      ? { family: "solana", chain: tx.chainKey, hash: tx.hash }
      : { chainId: tx.chainId, hash: tx.hash };
  return {
    runId: step.runId,
    stepKey: step.stepKey,
    seq,
    confirmations,
    signal: step.signal,
    ...(step.bundle === undefined ? {} : { bundle: step.bundle }),
    beginIrreversible: () => {
      step.beginIrreversible();
    },
    report: {
      submitted: (tx) => {
        step.emit({ type: "tx:submitted", tx: hash(tx), summary: tx.summary.title });
      },
      confirmed: (tx) => {
        step.emit({ type: "tx:confirmed", tx: hash(tx) });
      },
      failed: (tx, reason) => {
        step.emit({ type: "tx:failed", tx: hash(tx), reason });
      },
      note: (message) => {
        step.emit({ type: "log", level: "info", message });
      },
    },
  };
}
