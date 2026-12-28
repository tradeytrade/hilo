import { BaseError } from "viem";

export class ChainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChainError";
  }
}

/** A call that the chain refused: a revert, with the contract's reason when it gave one. */
export class RevertedError extends Error {
  constructor(readonly reason: string) {
    super(`reverted: ${reason}`);
    this.name = "RevertedError";
  }
}

/** Everything the errors inside a viem error say. May quote the RPC URL: only for matching. */
function detailsOf(error: BaseError): string {
  const said: string[] = [];
  error.walk((inner) => {
    said.push(inner instanceof BaseError ? inner.details : String(inner));
    return false;
  });
  return said.join("\n");
}

/** A fork could not read its source. Anvil answers with an internal error; viem calls it a revert. */
const FORK_READ_FAILED = /failed to get (?:storage|account|block|code)|max retries exceeded/i;

/** Whether the RPC, or the one a fork reads from, refused because of too many requests. */
export function isRateLimited(error: unknown): boolean {
  return (
    error instanceof BaseError &&
    (error.walk((inner) => (inner as { status?: unknown }).status === 429) !== null ||
      /HTTP error 429/i.test(detailsOf(error)))
  );
}

/** The call needs more gas than the node allows for one: a pool too thin for the amount, say. */
export function ranOutOfGas(error: unknown): boolean {
  return error instanceof BaseError && /out of gas|gas required exceeds/i.test(detailsOf(error));
}

/** The revert reason inside a viem error, without anything that could quote the RPC URL. */
export function revertReason(error: unknown): string | undefined {
  if (!(error instanceof BaseError) || FORK_READ_FAILED.test(detailsOf(error))) {
    return undefined;
  }
  let reason: string | undefined;
  error.walk((inner) => {
    if (reason !== undefined || !(inner instanceof BaseError)) {
      return false;
    }
    const named = inner as BaseError & {
      reason?: string;
      raw?: string;
      data?: { errorName?: string };
    };
    if (inner.name === "ContractFunctionRevertedError") {
      // viem gives any "internal error" of the RPC this name. A real one says so, or has its data.
      if (named.raw === undefined && !/revert/i.test(named.reason ?? "")) {
        return false;
      }
      reason = named.reason ?? named.data?.errorName ?? "no reason given";
    } else if (
      inner.name === "ExecutionRevertedError" ||
      /execution reverted/i.test(inner.details)
    ) {
      const text = /execution reverted:?\s*(.*)/i.exec(inner.details)?.[1]?.trim() ?? "";
      reason = text === "" ? "no reason given" : text;
    }
    return false;
  });
  return reason
    ?.replace(/https?:\/\/\S+/g, "[url]")
    .trim()
    .slice(0, 160);
}
