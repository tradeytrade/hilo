export type HiloErrorCode =
  | "invalid-graph"
  | "unknown-trigger"
  | "script-changed"
  | "run-finished"
  | "node-failed"
  | "bad-output"
  | "value-unset"
  | "bad-value"
  | "timeout"
  | "step-budget"
  | "stopped"
  | "cancelled"
  | "killed"
  | "step-over"
  | "rejected"
  | "insufficient-funds"
  | "insufficient-allowance"
  | "slippage"
  | "unknown-wallet"
  | "rpc";

export interface HiloErrorOptions {
  readonly nodeId?: string;
  readonly cause?: unknown;
  readonly retryable?: boolean;
  readonly outcomeUnknown?: boolean;
}

/** An error whose message is safe and useful to show in the UI. */
export class HiloError extends Error {
  readonly code: HiloErrorCode;
  readonly nodeId: string | undefined;
  readonly retryable: boolean;
  /** A transaction was sent and nobody knows yet whether it landed. No loop goes on past this. */
  readonly outcomeUnknown: boolean;

  constructor(code: HiloErrorCode, message: string, options: HiloErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "HiloError";
    this.code = code;
    this.nodeId = options.nodeId;
    this.retryable = options.retryable ?? false;
    this.outcomeUnknown = options.outcomeUnknown ?? false;
  }
}

/** A transient failure (RPC timeout, rate limit, dropped connection) that is safe to try again. */
export class RetryableError extends HiloError {
  constructor(message: string, options: Omit<HiloErrorOptions, "retryable"> = {}) {
    super("rpc", message, { ...options, retryable: true });
    this.name = "RetryableError";
  }
}

/** Wraps anything thrown by a node, keeping HiloErrors and adding the node they came from. */
export function toHiloError(error: unknown, nodeId: string): HiloError {
  if (error instanceof HiloError) {
    return error.nodeId !== undefined
      ? error
      : new HiloError(error.code, error.message, {
          nodeId,
          cause: error,
          retryable: error.retryable,
          outcomeUnknown: error.outcomeUnknown,
        });
  }
  const message = error instanceof Error ? error.message : String(error);
  return new HiloError("node-failed", message, { nodeId, cause: error });
}

/**
 * Errors after which several independent actions must not go on: the run ended, or a transaction was
 * sent and nobody knows what became of it.
 */
export function endsBatch(error: unknown): boolean {
  return (
    error instanceof HiloError &&
    (error.code === "killed" || error.code === "stopped" || error.outcomeUnknown)
  );
}
