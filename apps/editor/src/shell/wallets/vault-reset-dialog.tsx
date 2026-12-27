import { Button } from "@hilo/ui";
import { LoaderCircle } from "lucide-react";
import { Dialog } from "radix-ui";
import { useEffect, useId, useState, type ReactElement } from "react";
import { vault } from "../../runner/runner-store";
import type { ResetBalance, ResetPreview } from "../../runner/types";
import { showNotice } from "../../ui-store";

/** What the person types to confirm. The runner checks the same words (`vault-reset.ts`). */
const RESET_PHRASE = "reset development vault";

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const plural = (n: number, one: string, many = `${one}s`): string =>
  `${String(n)} ${n === 1 ? one : many}`;

const short = (address: string): string => `${address.slice(0, 6)}…${address.slice(-4)}`;

/** What goes, in a few lines: wallets by name, the rest by count. */
function Removed({ preview }: { readonly preview: ResetPreview }): ReactElement {
  const removedEarlier = preview.wallets.filter(({ archived }) => archived).length;
  return (
    <section aria-label="What is removed" className="mb-3">
      <p className="mb-1 font-semibold">Removed</p>
      <ul className="list-disc space-y-0.5 pl-5 text-xs">
        <li>
          The vault file and its 24 words: {plural(preview.wallets.length, "wallet")}
          {removedEarlier > 0 && ` (${String(removedEarlier)} removed earlier)`}
          {preview.wallets.length > 0 && ":"}
          {preview.wallets.length > 0 && (
            <ul className="mt-0.5 max-h-24 overflow-y-auto pl-1">
              {preview.wallets.map((wallet) => (
                <li key={wallet.id} className="flex gap-2">
                  <span className="truncate">{wallet.label}</span>
                  <span className="shrink-0 font-mono text-muted">{short(wallet.address)}</span>
                  {wallet.archived && <span className="shrink-0 text-muted">removed</span>}
                </li>
              ))}
            </ul>
          )}
        </li>
        <li>{plural(preview.schedules, "schedule")} and their grants</li>
        <li>
          The run history: {plural(preview.runs, "run")} and{" "}
          {plural(preview.transactions, "transaction")}
        </li>
        <li>The 24-hour spending record ({plural(preview.spends, "entry", "entries")})</li>
      </ul>
      <p className="mt-2 mb-1 font-semibold">Kept</p>
      <p className="text-xs">
        Your {plural(preview.scriptsKept, "saved script")}, spending limits and other settings.
        Blocks that pick a removed wallet ask for another one.
      </p>
    </section>
  );
}

/** What each wallet holds, network by network, or that the check could not answer. */
function Balances({
  preview,
  balances,
  problem,
}: {
  readonly preview: ResetPreview;
  readonly balances: readonly ResetBalance[] | undefined;
  readonly problem: string | undefined;
}): ReactElement {
  const labelOf = (id: string): string =>
    preview.wallets.find((wallet) => wallet.id === id)?.label ?? "A wallet";
  const rows =
    balances?.flatMap(({ walletId, check }) =>
      check.networks
        .filter(({ state }) => state !== "empty")
        .map((network) => ({
          key: `${walletId}:${network.chain}`,
          wallet: labelOf(walletId),
          network: `${network.name}${network.version === "mainnet" ? " (read only)" : ""}`,
          what:
            network.state === "holds"
              ? [
                  ...network.holdings,
                  ...(network.emptyAccounts === undefined
                    ? []
                    : [plural(network.emptyAccounts.count, "empty token account")]),
                ].join(", ")
              : `Could not check: ${network.problem ?? "no answer."}`,
          unchecked: network.state === "unchecked",
        })),
    ) ?? [];
  return (
    <section aria-label="What the wallets hold" aria-busy={balances === undefined} className="mb-3">
      <p className="mb-1 font-semibold">What these wallets hold</p>
      {problem !== undefined ? (
        <p className="text-xs text-danger">{problem}</p>
      ) : balances === undefined ? (
        <p className="flex items-center gap-2 text-xs text-muted">
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          Checking every testnet, Devnet and (read only) mainnet…
        </p>
      ) : rows.length === 0 ? (
        <p className="text-xs text-ok">Nothing on any network.</p>
      ) : (
        <>
          <ul className="max-h-32 divide-y divide-line overflow-y-auto text-xs">
            {rows.map((row) => (
              <li key={row.key} className="flex gap-2 py-0.5">
                <span className="w-28 shrink-0 truncate">{row.wallet}</span>
                <span className="w-32 shrink-0 truncate text-muted">{row.network}</span>
                <span className={row.unchecked ? "text-danger" : "text-warn"}>{row.what}</span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-muted">
            After the reset only the old 24 words reach these funds. Move what you want to keep
            first, or keep the words.
          </p>
        </>
      )}
    </section>
  );
}

/**
 * Resetting the development vault: shows what goes, what stays and what the wallets hold, then
 * asks for the vault password and a typed phrase. The "Create vault" flow follows.
 */
export function VaultResetDialog({ onClose }: { readonly onClose: () => void }): ReactElement {
  const [preview, setPreview] = useState<ResetPreview>();
  const [balances, setBalances] = useState<readonly ResetBalance[]>();
  const [balanceProblem, setBalanceProblem] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [password, setPassword] = useState("");
  const [typed, setTyped] = useState("");
  const [resetting, setResetting] = useState(false);
  const ids = { password: useId(), phrase: useId() };

  useEffect(() => {
    vault.resetPreview().then(setPreview, (error: unknown) => {
      setProblem(message(error));
    });
    vault.resetBalances().then(setBalances, (error: unknown) => {
      setBalanceProblem(message(error));
    });
  }, []);

  const checked = balances !== undefined || balanceProblem !== undefined;
  const blocked = (preview?.blockers.length ?? 0) > 0;
  const ready =
    preview?.vault === true &&
    checked &&
    !blocked &&
    !resetting &&
    password !== "" &&
    typed.trim().toLowerCase() === RESET_PHRASE;

  const reset = (): void => {
    setProblem(undefined);
    setResetting(true);
    vault.reset(password, typed).then(
      () => {
        showNotice("The development vault was reset. Create a new one in Wallets.");
        onClose();
      },
      (error: unknown) => {
        setResetting(false);
        setProblem(message(error));
      },
    );
  };

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !resetting) {
          onClose();
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-chrome/70" />
        <Dialog.Content
          aria-describedby="reset-what"
          className="fixed top-[8vh] left-1/2 z-50 max-h-[86vh] w-[560px] max-w-[94vw] -translate-x-1/2 overflow-y-auto rounded-lg border border-line-strong bg-panel p-5 shadow-window"
        >
          <Dialog.Title className="mb-1 text-base font-semibold">
            Reset the development vault?
          </Dialog.Title>
          <p id="reset-what" className="mb-3 text-muted">
            For a fresh start: Hilo forgets this vault and every wallet made from its words, and you
            create a new vault with new words. This cannot be undone in Hilo.
          </p>
          {preview === undefined ? (
            problem === undefined && <p className="mb-3 text-xs text-muted">Reading…</p>
          ) : (
            <>
              <Removed preview={preview} />
              <Balances preview={preview} balances={balances} problem={balanceProblem} />
              {blocked && (
                <ul
                  aria-label="What stops the reset"
                  className="mb-3 space-y-1 text-xs text-danger"
                >
                  {preview.blockers.map((blocker) => (
                    <li key={blocker}>{blocker}</li>
                  ))}
                </ul>
              )}
            </>
          )}
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (ready) {
                reset();
              }
            }}
          >
            <div>
              <label htmlFor={ids.password} className="mb-0.5 block text-xs text-muted">
                Vault password
              </label>
              <input
                id={ids.password}
                type="password"
                autoComplete="current-password"
                className="w-full rounded-sm border border-line bg-field px-2 py-1 text-ink"
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                }}
              />
            </div>
            <div>
              <label htmlFor={ids.phrase} className="mb-0.5 block text-xs text-muted">
                Type <b className="font-mono text-ink">{RESET_PHRASE}</b> to confirm
              </label>
              <input
                id={ids.phrase}
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-sm border border-line bg-field px-2 py-1 font-mono text-ink"
                value={typed}
                onChange={(event) => {
                  setTyped(event.target.value);
                }}
              />
            </div>
            <p role="status" className="min-h-5 text-xs text-danger">
              {problem ?? ""}
            </p>
            <div className="flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button variant="ghost" disabled={resetting}>
                  Cancel
                </Button>
              </Dialog.Close>
              <Button type="submit" className="border-danger text-danger" disabled={!ready}>
                {resetting ? "Resetting…" : "Reset vault"}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
