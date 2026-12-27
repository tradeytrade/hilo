import { formatUnits } from "@hilo/graph";
import { Button } from "@hilo/ui";
import { useEffect, useState, type ReactElement } from "react";
import { log } from "../../run/run-store";
import { runnerFetch } from "../../runner/client";
import { useConfirmations } from "../../runner/confirm-store";
import { useRunner } from "../../runner/runner-store";
import type { ApprovalView } from "../../runner/types";

function short(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

/**
 * Token approvals Hilo gave that are still above zero, on the network the balances show, with
 * Revoke. Revoking sets the allowance to 0, through the same confirmation as any transaction.
 */
export function Approvals(): ReactElement | null {
  const chain = useRunner((state) => state.balanceChain);
  const wallets = useRunner((state) => state.wallets);
  const version = useConfirmations((state) => state.txVersion);
  const [approvals, setApprovals] = useState<readonly ApprovalView[]>([]);
  const [busy, setBusy] = useState<string | undefined>();

  useEffect(() => {
    let current = true;
    runnerFetch<{ approvals: ApprovalView[] }>(
      `/api/v1/approvals?chain=${encodeURIComponent(chain)}`,
    ).then(
      (answer) => {
        if (current) {
          setApprovals(answer.approvals);
        }
      },
      () => {
        if (current) {
          setApprovals([]);
        }
      },
    );
    return () => {
      current = false;
    };
  }, [chain, version]);

  if (approvals.length === 0) {
    return null;
  }

  const revoke = async (approval: ApprovalView): Promise<void> => {
    const key = `${approval.owner}:${approval.token}:${approval.spender}`;
    setBusy(key);
    try {
      await runnerFetch("/api/v1/approvals/revoke", {
        method: "POST",
        body: {
          walletId: approval.walletId,
          chain,
          token: approval.token,
          spender: approval.spender,
        },
      });
    } catch (error) {
      log({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <section aria-label="Token approvals" className="space-y-1.5">
      <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">Token approvals</h3>
      <p className="text-xs text-muted">
        Contracts allowed to move tokens from your wallets. Revoke any you no longer need.
      </p>
      <ul className="space-y-1.5">
        {approvals.map((approval) => {
          const key = `${approval.owner}:${approval.token}:${approval.spender}`;
          const wallet = wallets.find((candidate) => candidate.id === approval.walletId);
          return (
            <li key={key} className="rounded-md bg-panel-2 px-2.5 py-1.5">
              <div className="flex items-center justify-between gap-2">
                <span>
                  {formatUnits(BigInt(approval.allowance), approval.decimals)} {approval.symbol}
                </span>
                <Button
                  disabled={busy !== undefined}
                  onClick={() => {
                    void revoke(approval);
                  }}
                >
                  Revoke
                </Button>
              </div>
              <div className="text-xs text-muted">
                {wallet?.label ?? short(approval.owner)} → spender{" "}
                <span className="font-mono" title={approval.spender}>
                  {short(approval.spender)}
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
