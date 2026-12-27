import { HiloError } from "@hilo/engine";
import { Patience } from "../tx/patience";
import { sleep } from "../tx/pipeline";

/**
 * Reads what a landed swap gave. The swap is done, whatever the RPC says now: a node that lags behind
 * the block is asked again, and if the RPC stays silent the error never says that the swap failed.
 */
export async function afterLanding<T>(
  read: () => Promise<T>,
  symbol: string,
  signal: AbortSignal,
  pauseMs = 1_000,
): Promise<T> {
  const patience = new Patience();
  for (;;) {
    try {
      return await read();
    } catch (error) {
      try {
        patience.failed(error);
      } catch {
        throw new HiloError(
          "rpc",
          `The swap landed, but the RPC could not say how much ${symbol} it gave. Look at the wallet before you run this again: another run would swap again.`,
          { cause: error, outcomeUnknown: true },
        );
      }
    }
    await sleep(pauseMs, signal);
  }
}
