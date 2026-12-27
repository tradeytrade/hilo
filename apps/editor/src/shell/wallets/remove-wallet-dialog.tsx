import { Button } from "@hilo/ui";
import { CircleCheck, CircleHelp, Coins, LoaderCircle } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useState, type ReactElement } from "react";
import { useRunner } from "../../runner/runner-store";
import type { NetworkCheckView, RunnerWallet } from "../../runner/types";
import {
  archiveWallet,
  checkRemoval,
  closeTokenAccounts,
  useRemovals,
} from "../../runner/wallet-removal";
import { showNotice } from "../../ui-store";

/** Rows shown while checking, so the dialog keeps its size when the results arrive. */
const CHECKING_ROWS: Record<RunnerWallet["family"], number> = { evm: 12, solana: 2 };

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function NetworkRow({ network }: { readonly network: NetworkCheckView }): ReactElement {
  const icon =
    network.state === "empty" ? (
      <CircleCheck className="size-3.5 text-ok" aria-hidden="true" />
    ) : network.state === "holds" ? (
      <Coins className="size-3.5 text-warn" aria-hidden="true" />
    ) : (
      <CircleHelp className="size-3.5 text-danger" aria-hidden="true" />
    );
  const what =
    network.state === "empty"
      ? "Empty"
      : network.state === "unchecked"
        ? `Could not check: ${network.problem ?? "no answer."}`
        : [
            ...network.holdings,
            ...(network.emptyAccounts === undefined
              ? []
              : [
                  `${String(network.emptyAccounts.count)} empty token account${network.emptyAccounts.count === 1 ? "" : "s"} (${network.emptyAccounts.rent} of rent)`,
                ]),
          ].join(", ");
  return (
    <li className="flex items-start gap-2 py-1">
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span className="w-36 shrink-0">
        {network.name}
        {network.version === "mainnet" && (
          <span className="ml-1 text-[11px] text-muted">read only</span>
        )}
      </span>
      <span className={network.state === "empty" ? "text-muted" : "text-ink"}>{what}</span>
    </li>
  );
}

/** Closing a Solana wallet's empty token accounts on Devnet, their rent going to another wallet. */
function CloseAccounts({
  wallet,
  network,
}: {
  readonly wallet: RunnerWallet;
  readonly network: NetworkCheckView;
}): ReactElement | null {
  const all = useRunner((state) => state.wallets);
  const others = all.filter((each) => each.family === "solana" && each.id !== wallet.id);
  const [rentTo, setRentTo] = useState(others[0]?.id ?? "");
  const [asked, setAsked] = useState(false);
  const accounts = network.emptyAccounts;
  if (accounts === undefined || !accounts.closable || others.length === 0) {
    return null;
  }
  return (
    <div className="mt-3 rounded-md border border-line bg-panel-2 p-3 text-xs">
      <p className="mb-2">
        {wallet.label} has {String(accounts.count)} empty token account
        {accounts.count === 1 ? "" : "s"} on {network.name}. Closing them returns {accounts.rent} of
        rent to the wallet you choose; you confirm the transaction as usual.
      </p>
      <div className="flex items-center gap-2">
        <label htmlFor="rent-to" className="shrink-0">
          Rent to
        </label>
        <select
          id="rent-to"
          className="w-full rounded-sm border border-line bg-field px-1 py-0.5 text-ink"
          value={rentTo}
          onChange={(event) => {
            setRentTo(event.target.value);
          }}
        >
          {others.map((each) => (
            <option key={each.id} value={each.id}>
              {each.label}
            </option>
          ))}
        </select>
        <Button
          className="shrink-0"
          disabled={asked}
          onClick={() => {
            setAsked(true);
            closeTokenAccounts(wallet.id, rentTo).catch((error: unknown) => {
              setAsked(false);
              showNotice(message(error));
            });
          }}
        >
          {asked ? "Waiting for confirmation…" : "Close accounts"}
        </Button>
      </div>
      {asked && <p className="mt-2 text-muted">Once it is confirmed, choose Check again below.</p>}
    </div>
  );
}

/**
 * Removing a wallet (ADR-0025): every network of its family is read when the dialog opens, and the
 * result says network by network what is left. Nothing is destroyed, so no password is asked.
 */
export function RemoveWalletDialog({
  wallet,
  onClose,
}: {
  readonly wallet: RunnerWallet;
  readonly onClose: () => void;
}): ReactElement {
  const review = useRemovals((state) => state.reviews.get(wallet.id));
  const checking = useRemovals((state) => state.checking.has(wallet.id));
  const [problem, setProblem] = useState<string | undefined>();

  const check = (): void => {
    setProblem(undefined);
    checkRemoval(wallet.id).catch((error: unknown) => {
      setProblem(message(error));
    });
  };
  // Read the networks when the dialog opens: the panel only knows the rules that need no network.
  useEffect(() => {
    checkRemoval(wallet.id).catch((error: unknown) => {
      setProblem(message(error));
    });
  }, [wallet.id]);

  const remove = (): void => {
    setProblem(undefined);
    archiveWallet(wallet.id).then(
      (result) => {
        if (result.removed) {
          showNotice(`${wallet.label} was removed. Restore it any time under Removed wallets.`);
          onClose();
        }
      },
      (error: unknown) => {
        setProblem(message(error));
      },
    );
  };

  const networks = review?.check?.networks;
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-chrome/70" />
        <Dialog.Content
          aria-describedby="remove-what"
          // Anchored near the top, not centred: results arriving make it longer, never move it.
          className="fixed top-[12vh] left-1/2 z-50 w-[520px] max-w-[94vw] -translate-x-1/2 rounded-lg border border-line-strong bg-panel p-5 shadow-window"
        >
          <Dialog.Title className="mb-1 text-base font-semibold">
            Remove {wallet.label} from Hilo?
          </Dialog.Title>
          <p id="remove-what" className="mb-3 text-muted">
            Nothing is destroyed: your backup words still derive this wallet, and Removed wallets
            brings it back with the same address. Hilo removes it only if it holds nothing on any
            network.
          </p>
          {(review?.blockers.length ?? 0) > 0 && (
            <ul aria-label="What keeps this wallet" className="mb-3 space-y-1 text-danger">
              {review?.blockers.map((blocker) => (
                <li key={blocker.message}>{blocker.message}</li>
              ))}
            </ul>
          )}
          <ul
            aria-label="Networks checked"
            aria-busy={checking}
            className="max-h-[45vh] divide-y divide-line overflow-y-auto text-xs"
          >
            {checking || networks === undefined
              ? Array.from({ length: CHECKING_ROWS[wallet.family] }, (_, row) => (
                  <li key={row} className="flex items-center gap-2 py-1 text-muted">
                    <LoaderCircle
                      className={`size-3.5 ${row === 0 ? "animate-spin" : "opacity-0"}`}
                      aria-hidden="true"
                    />
                    {row === 0 ? "Checking every network…" : " "}
                  </li>
                ))
              : networks.map((network) => <NetworkRow key={network.chain} network={network} />)}
          </ul>
          {review?.note !== undefined && <p className="mt-3 text-xs text-muted">{review.note}</p>}
          {!checking &&
            networks
              ?.filter((network) => network.emptyAccounts?.closable === true)
              .map((network) => (
                <CloseAccounts key={network.chain} wallet={wallet} network={network} />
              ))}
          <p role="status" className="mt-3 min-h-5 text-xs">
            {problem !== undefined ? (
              <span className="text-danger">{problem}</span>
            ) : checking || review?.check === undefined ? (
              ""
            ) : (
              <span className={review.removable ? "text-ok" : "text-warn"}>{review.reason}</span>
            )}
          </p>
          <div className="mt-4 flex justify-end gap-2">
            <Dialog.Close asChild>
              <Button variant="ghost">Cancel</Button>
            </Dialog.Close>
            <Button variant="ghost" disabled={checking} onClick={check}>
              Check again
            </Button>
            <Button
              className="border-danger text-danger"
              disabled={checking || review?.removable !== true}
              onClick={remove}
            >
              Remove wallet
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
