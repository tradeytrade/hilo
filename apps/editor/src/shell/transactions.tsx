import { Button } from "@hilo/ui";
import { clsx } from "clsx";
import { ExternalLink } from "lucide-react";
import { useEffect, useState, type ReactElement } from "react";
import { log } from "../run/run-store";
import { runnerFetch } from "../runner/client";
import { useConfirmations } from "../runner/confirm-store";
import { useRunner } from "../runner/runner-store";
import { MainnetTag } from "./place-tag";
import type { TxState, TxView } from "../runner/types";

const STATE: Record<TxState, { text: string; tone: string }> = {
  signed: { text: "Sending", tone: "text-info" },
  broadcast: { text: "Pending", tone: "text-info" },
  confirmed: { text: "Confirmed", tone: "text-ok" },
  failed: { text: "Reverted", tone: "text-danger" },
  replaced: { text: "Replaced", tone: "text-muted" },
  cancelled: { text: "Cancelled", tone: "text-warn" },
  refused: { text: "Refused", tone: "text-danger" },
  stopping: { text: "Cancelling", tone: "text-warn" },
  expired: { text: "Expired", tone: "text-warn" },
};

const PENDING: readonly TxState[] = ["signed", "broadcast", "stopping"];

function shortHash(hash: string): string {
  return `${hash.slice(0, 8)}…${hash.slice(-6)}`;
}

/** The runner's transactions, newest first, with Speed up and Cancel for those still pending. */
export function Transactions(): ReactElement | null {
  const connected = useRunner((state) => state.connection.state === "connected");
  const version = useConfirmations((state) => state.txVersion);
  const [transactions, setTransactions] = useState<readonly TxView[]>([]);
  const [busy, setBusy] = useState<string | undefined>();

  useEffect(() => {
    if (!connected) {
      return;
    }
    let current = true;
    runnerFetch<{ transactions: TxView[] }>("/api/v1/transactions").then(
      (answer) => {
        if (current) {
          setTransactions(answer.transactions);
        }
      },
      () => {
        // Shown again on the next change; the console already reports a lost runner.
      },
    );
    return () => {
      current = false;
    };
  }, [connected, version]);

  if (!connected || transactions.length === 0) {
    return null;
  }
  const replaced = new Set(transactions.map((tx) => tx.replaces).filter((id) => id !== null));

  const replace = async (tx: TxView, kind: "speed-up" | "cancel"): Promise<void> => {
    setBusy(tx.id);
    try {
      // The runner asks for confirmation again; the outcome arrives as a notice.
      await runnerFetch(`/api/v1/transactions/${tx.id}/${kind}`, { method: "POST" });
    } catch (error) {
      log({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <section aria-label="Transactions" className="mt-4">
      <h3 className="mb-1.5 text-xs font-semibold tracking-wide text-muted uppercase">
        Transactions
      </h3>
      <ul className="space-y-1.5">
        {transactions.map((tx) => {
          const actionable = PENDING.includes(tx.state) && !replaced.has(tx.id);
          return (
            <li key={tx.id} className="rounded-md bg-panel-2 px-2.5 py-1.5">
              <div className="flex justify-between gap-2">
                <span className="truncate font-medium">{tx.title}</span>
                <span className={clsx("shrink-0", STATE[tx.state].tone)}>
                  {STATE[tx.state].text}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted">
                <MainnetTag chain={tx.chain} />
                <span>
                  {new Date(tx.createdAt).toLocaleTimeString("en-GB")} ·{" "}
                  {tx.nonce === null ? null : `nonce ${String(tx.nonce)} · `}
                </span>
                {tx.explorer === null ? (
                  <span className="font-mono">{shortHash(tx.hash)}</span>
                ) : (
                  <a
                    href={tx.explorer}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-info hover:underline"
                  >
                    {shortHash(tx.hash)}
                    <ExternalLink aria-hidden className="size-3" />
                    <span className="sr-only">(opens the block explorer)</span>
                  </a>
                )}
              </div>
              {tx.rule === null ? null : (
                <p className="text-xs text-muted">Matched rule: {tx.rule}</p>
              )}
              {actionable ? (
                <div className="mt-1.5 flex gap-2">
                  <Button
                    disabled={busy !== undefined}
                    title={
                      tx.nonce === null
                        ? "Sends the same signed transaction again. It can only land once."
                        : "Replaces it with a higher fee."
                    }
                    onClick={() => {
                      void replace(tx, "speed-up");
                    }}
                  >
                    Speed up
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={busy !== undefined || tx.state === "stopping"}
                    title={
                      tx.nonce === null
                        ? "Stops sending it. Unless it already got through, it expires in about a minute."
                        : "Replaces it with an empty transaction."
                    }
                    onClick={() => {
                      void replace(tx, "cancel");
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
