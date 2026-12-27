import { Gauge } from "lucide-react";
import { useEffect, useState, type ReactElement } from "react";
import { useRunner } from "../../runner/runner-store";
import { LIMITED_FOR_MS, endpointAdvice } from "../../runner/endpoint-advice";
import type { RunnerChain } from "../../runner/types";

/**
 * Says when the shown Solana network runs on a public endpoint, and what to put in .env instead. It
 * keeps its place while balances load, so the list below does not move.
 */
export function EndpointNote({
  chain,
}: {
  readonly chain: RunnerChain | undefined;
}): ReactElement | null {
  const limitedAt = useRunner((state) => state.rpcLimitedAt);
  const [now, setNow] = useState(() => Date.now());
  // The warning goes away by itself a minute after the last refusal.
  useEffect(() => {
    if (limitedAt === undefined) {
      return undefined;
    }
    const timer = setTimeout(
      () => {
        setNow(Date.now());
      },
      Math.max(0, limitedAt + LIMITED_FOR_MS - Date.now()),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [limitedAt]);
  const advice = endpointAdvice(chain);
  const limited = limitedAt !== undefined && Math.max(now, limitedAt) - limitedAt < LIMITED_FOR_MS;
  if (advice === undefined && !limited) {
    return null;
  }
  return (
    <div role="note" aria-label="RPC endpoint" className="flex gap-1.5 text-xs text-muted">
      <Gauge
        className={`mt-0.5 size-3.5 shrink-0 ${limited ? "text-warn" : ""}`}
        aria-hidden="true"
      />
      <p>
        {limited && (
          <span className="text-warn">
            The RPC is limiting requests: Hilo spaces them out and retries.{" "}
          </span>
        )}
        {advice}
      </p>
    </div>
  );
}
