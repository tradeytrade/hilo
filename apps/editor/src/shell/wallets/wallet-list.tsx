import {
  findChain,
  nativeToken,
  networkOfChain,
  scaledCoins,
  vaultOfNetwork,
  type ChainFamily,
  type VaultKind,
} from "@hilo/graph";
import { Button } from "@hilo/ui";
import { Archive, Copy, ExternalLink, Lock, Plus, RefreshCw, Undo2 } from "lucide-react";
import { useEffect, useState, type ReactElement } from "react";
import { NetworkIcon } from "../../networks/network-icon";
import { NetworkOptions } from "../../canvas/values/network-options";
import { TextField } from "../../canvas/values/text-field";
import {
  createWallet,
  fundOnFork,
  refreshWallets,
  renameWallet,
  setBalanceChain,
  useRunner,
  lockVaults,
  vaultOf,
  watchBalances,
} from "../../runner/runner-store";
import type { RunnerWallet } from "../../runner/types";
import {
  CHECK_TTL_MS,
  loadRemovals,
  restoreWallet,
  useRemovals,
  whyKept,
} from "../../runner/wallet-removal";
import { showNotice } from "../../ui-store";
import type { ShowWords } from "./backup-words";
import { EndpointNote } from "./endpoint-note";
import { PasswordForm } from "./password-form";
import { RemoveWalletDialog } from "./remove-wallet-dialog";

const NO_TOKENS: readonly string[] = [];

/** What "Add … (fork)" gives: 10 ETH, or 10,000 POL. The runner adds the same. */
function playMoney(network: ReturnType<typeof networkOfChain>): string {
  return Number(scaledCoins(network ?? { coinScale: 1 }, 10)).toLocaleString("en-GB");
}

/** "0 POL": the wallet needs some before it can do anything on a testnet. */
function isEmpty(balance: string | undefined): boolean {
  return balance?.startsWith("0 ") === true;
}

/** Which wallets a list is about: one family of one vault. */
interface WalletSet {
  readonly family: ChainFamily;
  readonly kind: VaultKind;
}

function NewWallet({ family, kind }: WalletSet): ReactElement {
  const [label, setLabel] = useState("");
  return (
    <form
      className="flex gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        // Cleared now, not when the runner answers, so nothing typed meanwhile is lost.
        const name = label.trim() === "" ? "Wallet" : label;
        setLabel("");
        createWallet(name, family, kind).catch((error: unknown) => {
          showNotice(error instanceof Error ? error.message : String(error));
        });
      }}
    >
      <input
        aria-label="New wallet label"
        placeholder="Label, e.g. Savings"
        className="w-full rounded-sm border border-line bg-field px-2 py-1 text-ink"
        value={label}
        onChange={(event) => {
          setLabel(event.target.value);
        }}
      />
      <Button type="submit" className="shrink-0">
        <Plus className="size-3.5" aria-hidden="true" />
        {family === "solana" ? "New Solana wallet" : "New wallet"}
      </Button>
    </form>
  );
}

function RevealBackup({
  kind,
  onWords,
}: {
  readonly kind: VaultKind;
  readonly onWords: ShowWords;
}): ReactElement {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button
        type="button"
        className="text-xs text-muted underline hover:text-ink"
        onClick={() => {
          setOpen(true);
        }}
      >
        Show backup words
      </button>
    );
  }
  return (
    <PasswordForm
      submitLabel="Show words"
      onSubmit={async (password) => {
        const vault = vaultOf(kind);
        onWords(await vault.reveal(password), vault);
      }}
    >
      <p className="text-xs text-muted">
        Enter your {kind === "mainnet" ? "mainnet " : ""}password to see the 24 words again.
      </p>
    </PasswordForm>
  );
}

const failed = (error: unknown): void => {
  showNotice(error instanceof Error ? error.message : String(error));
};

/**
 * The Remove action of one wallet. It keeps its place and size whatever it knows, so nothing in
 * the row moves; when a rule or a recent check keeps the wallet, it is off and says why.
 */
function RemoveAction({
  wallet,
  onRemove,
}: {
  readonly wallet: RunnerWallet;
  readonly onRemove: () => void;
}): ReactElement {
  const review = useRemovals((state) => state.reviews.get(wallet.id));
  const checking = useRemovals((state) => state.checking.has(wallet.id));
  // A check keeps the button off for a minute; then it may be checked again.
  const [now, setNow] = useState(() => Date.now());
  const checkedAt = review?.check?.checkedAt;
  useEffect(() => {
    if (checkedAt === undefined) {
      return undefined;
    }
    const timer = setTimeout(
      () => {
        setNow(Date.now());
      },
      Math.max(0, checkedAt + CHECK_TTL_MS - Date.now()),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [checkedAt]);
  const kept = whyKept(review, now);
  return (
    <button
      type="button"
      aria-label={`Remove ${wallet.label}`}
      aria-disabled={kept !== undefined || checking}
      title={checking ? "Checking every network…" : (kept ?? `Remove ${wallet.label} from Hilo`)}
      className="hover:text-ink aria-disabled:cursor-not-allowed aria-disabled:opacity-40 aria-disabled:hover:text-muted"
      onClick={() => {
        if (kept === undefined && !checking) {
          onRemove();
        }
      }}
    >
      <Archive className="size-3" aria-hidden="true" />
    </button>
  );
}

/** Wallets removed from Hilo, each one click from coming back (ADR-0025). */
function RemovedWallets({ family, kind }: WalletSet): ReactElement | null {
  const archived = useRunner((state) => state.archivedWallets).filter(
    (wallet) => wallet.family === family && wallet.vault === kind,
  );
  const [open, setOpen] = useState(false);
  if (archived.length === 0) {
    return null;
  }
  return (
    <details
      open={open}
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
      }}
      className="text-xs"
    >
      <summary className="cursor-pointer text-muted hover:text-ink">
        Removed wallets ({String(archived.length)})
      </summary>
      <ul aria-label="Removed wallets" className="mt-1 space-y-1">
        {archived.map((wallet) => (
          <li
            key={wallet.id}
            className="flex items-center gap-2 rounded-md bg-panel-2 px-2.5 py-1.5 text-muted"
          >
            <span className="min-w-0 flex-1 truncate">
              <span className="text-ink">{wallet.label}</span>{" "}
              <span className="font-mono" title={wallet.address}>
                {`${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}`}
              </span>
            </span>
            <Button
              variant="ghost"
              className="h-6 px-2 text-xs"
              aria-label={`Restore ${wallet.label}`}
              onClick={() => {
                restoreWallet(wallet.id).catch(failed);
              }}
            >
              <Undo2 className="size-3" aria-hidden="true" />
              Restore
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** The wallets of one vault, with their balances on the network chosen above them. */
export function WalletList({
  kind = "development",
  onWords,
}: {
  readonly kind?: VaultKind;
  readonly onWords: ShowWords;
}): ReactElement {
  const [removing, setRemoving] = useState<RunnerWallet | undefined>();
  const everyWallet = useRunner((state) => state.wallets);
  const allWallets = everyWallet.filter((wallet) => wallet.vault === kind);
  const tokenBalances = useRunner((state) => state.tokenBalances);
  const balances = useRunner((state) => state.balances);
  const balanceError = useRunner((state) => state.balanceError);
  const loading = useRunner((state) => state.balancesLoading);
  const chains = useRunner((state) => state.chains).filter(
    ({ network }) => vaultOfNetwork(network) === kind,
  );
  const chainKey = useRunner((state) => state.balanceChain);
  const chain = chains.find((candidate) => candidate.key === chainKey);
  const family = chain?.family ?? findChain(chainKey)?.family ?? "evm";
  const network = networkOfChain(chainKey);
  const coin = nativeToken(findChain(chainKey)?.key ?? "base").symbol;
  const wallets = allWallets.filter((wallet) => wallet.family === family);
  const others = allWallets.length - wallets.length;
  // Balances are read only while this panel shows them.
  useEffect(() => watchBalances(), []);
  // The rules that need no network (pending transactions, schedules, last wallet), per wallet.
  useEffect(() => {
    loadRemovals().catch(() => undefined);
  }, [everyWallet]);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1">
        {network !== undefined && <NetworkIcon network={network.key} />}
        <select
          aria-label="Network for balances"
          className="w-full rounded-sm border border-line bg-field px-1 py-0.5 text-ink"
          value={chainKey}
          onChange={(event) => {
            setBalanceChain(event.target.value);
          }}
        >
          <NetworkOptions chains={chains} />
        </select>
        <Button
          variant="ghost"
          className="px-2"
          aria-label="Refresh wallets and balances"
          onClick={() => {
            refreshWallets().catch((error: unknown) => {
              showNotice(error instanceof Error ? error.message : String(error));
            });
          }}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          className="px-2"
          aria-label="Lock the vault"
          title="Lock"
          onClick={() => void lockVaults()}
        >
          <Lock className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
      <EndpointNote chain={chain} />
      {balanceError !== undefined && <p className="text-xs text-warn">{balanceError}</p>}
      <ul className="space-y-1.5" aria-label="Wallets">
        {wallets.map((wallet) => (
          <li
            key={wallet.id}
            className="rounded-md border-l-3 border-pin-wallet bg-panel-2 px-2.5 py-1.5"
          >
            <div className="flex items-center justify-between gap-2 font-semibold">
              <div className="min-w-0 flex-1">
                <TextField
                  label={`Label of wallet ${String(wallet.index)}`}
                  value={wallet.label}
                  onCommit={(text) => {
                    void renameWallet(wallet.id, text).catch((error: unknown) => {
                      showNotice(error instanceof Error ? error.message : String(error));
                    });
                    return undefined;
                  }}
                />
              </div>
              <span className="shrink-0" aria-label={`Balance of ${wallet.label}`}>
                {balances.get(wallet.id) ??
                  (loading ? (
                    <span
                      role="status"
                      aria-label="Reading the balance"
                      className="inline-block h-3 w-14 animate-pulse rounded-sm bg-line align-middle"
                    />
                  ) : (
                    "—"
                  ))}
              </span>
            </div>
            <div className="flex items-center gap-1.5 font-mono text-[11.5px] text-muted">
              <span
                title={wallet.address}
              >{`${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}`}</span>
              <button
                type="button"
                aria-label={`Copy address of ${wallet.label}`}
                className="hover:text-ink"
                onClick={() => {
                  navigator.clipboard.writeText(wallet.address).catch(() => {
                    showNotice("The browser did not allow copying.");
                  });
                }}
              >
                <Copy className="size-3" aria-hidden="true" />
              </button>
              {chain?.addressUrl !== null && chain?.addressUrl !== undefined && (
                <a
                  href={chain.addressUrl.replace("{address}", wallet.address)}
                  target="_blank"
                  rel="noreferrer noopener"
                  aria-label={`${wallet.label} on the explorer`}
                  className="hover:text-ink"
                >
                  <ExternalLink className="size-3" aria-hidden="true" />
                </a>
              )}
              <span className="ml-auto flex items-center gap-1.5">
                {chain?.network === "fork" && (
                  <button
                    type="button"
                    className="font-sans text-[11px] underline hover:text-ink"
                    onClick={() => {
                      fundOnFork(wallet.id, chain.key).catch((error: unknown) => {
                        showNotice(error instanceof Error ? error.message : String(error));
                      });
                    }}
                  >
                    Add {playMoney(network)} {coin} (fork)
                  </button>
                )}
                {typeof chain?.faucetUrl === "string" && isEmpty(balances.get(wallet.id)) && (
                  <a
                    href={chain.faucetUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    title={`Free ${coin} for ${chain.name}. Copy this wallet's address first.`}
                    className="font-sans text-[11px] underline hover:text-ink"
                  >
                    Get test {coin}
                  </a>
                )}
                <RemoveAction
                  wallet={wallet}
                  onRemove={() => {
                    setRemoving(wallet);
                  }}
                />
              </span>
            </div>
            {(tokenBalances.get(wallet.id) ?? NO_TOKENS).map((text) => (
              <div key={text} className="text-right text-xs text-muted">
                {text}
              </div>
            ))}
          </li>
        ))}
      </ul>
      {wallets.length === 0 && (
        <p className="text-xs text-muted">
          {family === "solana"
            ? "No Solana wallets yet. They come from the same backup words as this vault's EVM wallets."
            : "No wallets yet. Create the first one."}
        </p>
      )}
      {others > 0 && (
        <p className="text-xs text-muted">
          {others === 1 ? "1 more wallet" : `${String(others)} more wallets`} on{" "}
          {family === "solana" ? "EVM" : "Solana"} networks: choose one above to see{" "}
          {others === 1 ? "it" : "them"}.
        </p>
      )}
      <NewWallet family={family} kind={kind} />
      <RemovedWallets family={family} kind={kind} />
      {removing !== undefined && (
        <RemoveWalletDialog
          wallet={removing}
          onClose={() => {
            setRemoving(undefined);
          }}
        />
      )}
      <RevealBackup kind={kind} onWords={onWords} />
    </div>
  );
}
