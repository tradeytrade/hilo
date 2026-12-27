import type { GraphIssue, Json, TxHash, TypedJson } from "@hilo/graph";
import type { HiloErrorCode } from "./errors";
import type { ExecutionMode } from "./modes";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type RunStatus = "succeeded" | "failed" | "cancelled" | "killed";

/** Values of a step, keyed by pin name, in JSON form so events can cross a worker or a socket. */
export type StepValues = Readonly<Record<string, TypedJson>>;

export interface ErrorInfo {
  readonly code: HiloErrorCode;
  readonly message: string;
  readonly nodeId?: string;
}

interface StepRef {
  readonly nodeId: string;
  readonly stepKey: string;
}

export type RunEventBody =
  | {
      readonly type: "run:started";
      readonly scriptId: string;
      readonly triggerId: string;
      readonly mode: ExecutionMode;
      readonly resumed: boolean;
    }
  | { readonly type: "run:invalid"; readonly issues: readonly GraphIssue[] }
  | ({ readonly type: "node:start"; readonly inputs: StepValues } & StepRef)
  | ({
      readonly type: "node:success";
      readonly outputs: StepValues;
      /** Exec outputs that fire next. */
      readonly next: readonly string[];
    } & StepRef)
  | ({ readonly type: "node:error"; readonly error: ErrorInfo } & StepRef)
  | ({
      readonly type: "node:retry";
      readonly attempt: number;
      readonly delayMs: number;
      /** What failed, in words: the block says it is waiting for this. */
      readonly reason?: string;
    } & StepRef)
  /** A step that already completed before a resume; its recorded outputs are reused. */
  | ({
      readonly type: "node:skipped";
      readonly outputs: StepValues;
      readonly next: readonly string[];
    } & StepRef)
  /** A pure node was computed for the step `stepKey`. */
  | ({ readonly type: "node:evaluated"; readonly outputs: StepValues } & StepRef)
  /** One item of a loop ended. The counts include it. */
  | ({
      readonly type: "loop:item";
      readonly index: number;
      readonly total: number;
      readonly succeeded: number;
      readonly failed: number;
      readonly error?: ErrorInfo;
    } & StepRef)
  | ({
      readonly type: "log";
      readonly level: LogLevel;
      readonly message: string;
      readonly data?: Readonly<Record<string, Json>>;
    } & StepRef)
  | ({
      readonly type: "confirm:requested";
      readonly title: string;
      readonly details: Readonly<Record<string, string>>;
    } & StepRef)
  | ({ readonly type: "confirm:resolved"; readonly approved: boolean } & StepRef)
  | ({ readonly type: "tx:submitted"; readonly tx: TxHash; readonly summary: string } & StepRef)
  | ({ readonly type: "tx:confirmed"; readonly tx: TxHash } & StepRef)
  | ({ readonly type: "tx:failed"; readonly tx: TxHash; readonly reason: string } & StepRef)
  | { readonly type: "run:finished"; readonly status: RunStatus; readonly error?: ErrorInfo };

/** Every event carries its run, a gapless sequence number, and the script clock's time. */
export type RunEvent = RunEventBody & {
  readonly runId: string;
  readonly seq: number;
  readonly at: number;
};

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** Events a capability may emit; the engine adds the step it belongs to. */
export type StepEvent = DistributiveOmit<
  Extract<RunEventBody, { type: "tx:submitted" | "tx:confirmed" | "tx:failed" | "log" }>,
  keyof StepRef
>;
