import {
  networkOfChain,
  requireNetwork,
  vaultOfChain,
  versionOf,
  type VaultKind,
} from "@hilo/graph";
import { Button } from "@hilo/ui";
import { clsx } from "clsx";
import { ToggleGroup } from "radix-ui";
import { useState, type ReactElement } from "react";
import { homeChain } from "../networks/script-network";
import { useRunStore } from "../run/run-store";
import {
  NO_POSITIONS,
  connectRunner,
  disconnectTab,
  endOtherSessions,
  setBalanceChain,
  useRunner,
  vaultOf,
  type VaultActions,
} from "../runner/runner-store";
import type { KeystoreStatus } from "../runner/types";
import { useGuardVault } from "../runner/vault-names";
import { claimSession, codeFromText } from "../runner/session";
import { showNotice, useUi } from "../ui-store";
import { EmptyState } from "./empty-state";
import { BackupWords, type ShowWords } from "./wallets/backup-words";
import { PasswordForm } from "./wallets/password-form";
import { RestoreVault } from "./wallets/restore-vault";
import { WalletList } from "./wallets/wallet-list";
import { Approvals } from "./wallets/approvals";
import { SpendingLimits } from "./wallets/spending-limits";
import { MAINNET_PHRASE, phraseTyped } from "./wallets/mainnet-phrase";
import { MainnetPhrase } from "./wallets/mainnet-phrase-field";
import { VaultResetDialog } from "./wallets/vault-reset-dialog";

/** "Disconnect this tab", and ending every other tab's session with the vault password. */
function SessionControls(): ReactElement {
  const hasVault = useRunner(
    (state) => state.keystore !== undefined && state.keystore.state !== "none",
  );
  const guard = useGuardVault();
  const [ending, setEnding] = useState(false);
  const [resetting, setResetting] = useState(false);
  return (
    <section aria-label="Sessions" className="space-y-2">
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        <button
          type="button"
          className="text-xs text-muted underline hover:text-ink"
          onClick={() => void disconnectTab()}
        >
          Disconnect this tab
        </button>
        {hasVault && !ending && (
          <button
            type="button"
            className="text-xs text-muted underline hover:text-ink"
            onClick={() => {
              setEnding(true);
            }}
          >
            End other sessions…
          </button>
        )}
        {hasVault && (
          <button
            type="button"
            className="text-xs text-muted underline hover:text-danger"
            onClick={() => {
              setResetting(true);
            }}
          >
            Reset development vault…
          </button>
        )}
      </div>
      {resetting && (
        <VaultResetDialog
          onClose={() => {
            setResetting(false);
          }}
        />
      )}
      {ending && (
        <PasswordForm
          submitLabel="End other sessions"
          onSubmit={async (password) => {
            const ended = await endOtherSessions(password);
            setEnding(false);
            showNotice(
              ended === 1 ? "Ended 1 other session." : `Ended ${String(ended)} other sessions.`,
            );
          }}
        >
          <p className="text-xs text-muted">
            Every other tab or browser connected to this runner is disconnected. Only this tab
            stays.{guard === "mainnet" ? " Enter your mainnet vault password." : ""}
          </p>
        </PasswordForm>
      )}
    </section>
  );
}

function SimulatedWallets(): ReactElement {
  const wallets = useRunStore((state) => state.wallets);
  return (
    <section aria-label="Simulated wallets">
      <p className="font-semibold text-ink">Simulation</p>
      <p className="mb-2 text-xs text-muted">
        Play money, as the last simulation left it. Wallets a simulation creates are not real: never
        send anything to them.
      </p>
      <ul className="space-y-1.5">
        {wallets.map(({ id, label, address, balances: [native, ...tokens] }) => (
          <li key={id} className="rounded-md border-l-3 border-pin-wallet bg-panel-2 px-2.5 py-1.5">
            <div className="flex justify-between gap-2 font-semibold">
              <span>{label}</span>
              <span>{native}</span>
            </div>
            <div className="flex items-center gap-1.5 font-mono text-[11.5px] text-muted">
              {/* Not copyable: nobody has a key for it, so real money sent there would be lost. */}
              <span title="Exists only in the simulation">{`${address.slice(0, 6)}…${address.slice(-4)}`}</span>
            </div>
            {tokens.length > 0 && (
              <div className="font-mono text-[11.5px] text-muted">{tokens.join(" · ")}</div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function PasteLink({ reason }: { readonly reason: string | undefined }): ReactElement {
  const [text, setText] = useState("");
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        const code = codeFromText(text);
        if (code === undefined) {
          showNotice("That is not a runner link. It ends with #code= and 64 characters.");
          return;
        }
        setText("");
        claimSession(code)
          .then(() => connectRunner())
          .catch((error: unknown) => {
            showNotice(error instanceof Error ? error.message : String(error));
          });
      }}
    >
      <EmptyState title="Connect to the runner">
        Open the link the runner printed in its terminal, or paste it here. Each link works once.
      </EmptyState>
      {reason !== undefined && <p className="text-xs text-warn">{reason}</p>}
      <input
        aria-label="Runner link"
        placeholder="http://127.0.0.1:5173/#code=…"
        className="w-full rounded-sm border border-line bg-field px-2 py-1 text-ink"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
      />
      <Button type="submit">Connect</Button>
    </form>
  );
}

interface VaultProps {
  readonly kind: VaultKind;
  readonly onWords: ShowWords;
}

function CreateVault({ kind, onWords }: VaultProps): ReactElement {
  const mainnet = kind === "mainnet";
  const [phrase, setPhrase] = useState("");
  const [restoring, setRestoring] = useState(false);
  if (restoring) {
    return (
      <RestoreVault
        kind={kind}
        onCancel={() => {
          setRestoring(false);
        }}
      />
    );
  }
  return (
    <div className="space-y-3">
      <PasswordForm
        confirm
        submitLabel={mainnet ? "Create mainnet vault" : "Create vault"}
        canSubmit={!mainnet || phraseTyped(phrase)}
        onSubmit={async (password) => {
          const vault = vaultOf(kind);
          onWords(await vault.create(password, mainnet ? MAINNET_PHRASE : undefined), vault);
        }}
      >
        {mainnet ? (
          <>
            <p className="font-semibold text-ink">Create your mainnet vault</p>
            <p className="text-xs text-muted">
              For real money: a new seed phrase of its own, apart from your development wallets. It
              stays encrypted on this machine, and only its 24 words can restore it. Choose a
              password you use nowhere else, not even for the development vault.
            </p>
            <MainnetPhrase value={phrase} onChange={setPhrase} />
          </>
        ) : (
          <>
            <p className="font-semibold text-ink">Create your development vault</p>
            <p className="text-xs text-muted">
              One seed phrase for every wallet on the fork and testnets. It stays encrypted on this
              machine.
            </p>
          </>
        )}
      </PasswordForm>
      <button
        type="button"
        className="text-xs text-muted underline hover:text-ink"
        onClick={() => {
          setRestoring(true);
        }}
      >
        Restore from 24 words instead
      </button>
    </div>
  );
}

/** Unlocked, but the backup was never checked (e.g. the page was reloaded during the check). */
function FinishBackup({ kind, onWords }: VaultProps): ReactElement {
  return (
    <PasswordForm
      submitLabel="Show words"
      onSubmit={async (password) => {
        const vault = vaultOf(kind);
        onWords(await vault.reveal(password), vault);
      }}
    >
      <p className="font-semibold text-ink">Finish your backup</p>
      <p className="text-xs text-muted">
        The wallets stay closed until you check your backup words. Enter your password to see them
        again.
      </p>
    </PasswordForm>
  );
}

const VAULT_TABS: readonly (readonly [VaultKind, string, string])[] = [
  ["development", "Development", "Wallets for forks and testnets"],
  ["mainnet", "Mainnet", "Wallets with real money, from their own backup words"],
];

/**
 * One vault at a time, so their wallets can never be mistaken for each other. It follows the
 * network shown, which follows the mode; choosing a vault shows the same network in it.
 */
function VaultSwitch({ kind }: { readonly kind: VaultKind }): ReactElement {
  const show = (next: VaultKind): void => {
    const network = networkOfChain(useRunner.getState().balanceChain) ?? requireNetwork("base");
    setBalanceChain(
      next === "mainnet" ? (versionOf(network.key, "mainnet") ?? "base") : homeChain(network.key),
    );
  };
  return (
    <ToggleGroup.Root
      type="single"
      value={kind}
      aria-label="Vault"
      className="flex rounded-md bg-panel-2 p-0.5"
      onValueChange={(value) => {
        const chosen = VAULT_TABS.find(([key]) => key === value);
        if (chosen !== undefined) {
          show(chosen[0]);
        }
      }}
    >
      {VAULT_TABS.map(([key, label, title]) => (
        <ToggleGroup.Item
          key={key}
          value={key}
          title={title}
          className={clsx(
            "flex-1 rounded-[5px] px-2 py-1 text-xs text-muted hover:text-ink",
            key === "mainnet"
              ? "data-[state=on]:bg-mainnet data-[state=on]:font-semibold data-[state=on]:text-on-fill"
              : "data-[state=on]:bg-line data-[state=on]:text-ink",
          )}
        >
          {label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}

function RunnerWallets({ onWords }: { onWords: ShowWords }): ReactElement {
  const connection = useRunner((state) => state.connection);
  const keystore = useRunner((state) => state.keystore);
  const mainnetKeystore = useRunner((state) => state.mainnetKeystore);
  const shown = useRunner((state) => vaultOfChain(state.balanceChain));
  if (connection.state === "needs-link") {
    return <PasteLink reason={connection.reason} />;
  }
  if (connection.state !== "connected" || keystore === undefined) {
    return <></>;
  }
  // Without HILO_ENABLE_MAINNET=true there is one vault, and nothing to switch.
  if (mainnetKeystore === undefined) {
    return (
      <VaultSection key="development" kind="development" keystore={keystore} onWords={onWords} />
    );
  }
  const kind = shown ?? "development";
  return (
    <>
      <VaultSwitch kind={kind} />
      <VaultSection
        key={kind}
        kind={kind}
        keystore={kind === "mainnet" ? mainnetKeystore : keystore}
        onWords={onWords}
      />
    </>
  );
}

/** One vault, whatever state it is in: to create, locked, waiting for its backup check, or open. */
function VaultSection({
  kind,
  keystore,
  onWords,
}: VaultProps & { readonly keystore: KeystoreStatus }): ReactElement {
  if (keystore.state === "none") {
    return <CreateVault kind={kind} onWords={onWords} />;
  }
  if (keystore.state === "locked") {
    return (
      <PasswordForm submitLabel="Unlock" onSubmit={vaultOf(kind).unlock}>
        <p className="font-semibold text-ink">
          {kind === "mainnet" ? "The mainnet vault is locked" : "The vault is locked"}
        </p>
        <p className="text-xs text-muted">
          It locks itself after {keystore.autoLockMinutes} minutes without activity.
        </p>
      </PasswordForm>
    );
  }
  return keystore.backupVerified ? (
    <>
      <WalletList kind={kind} onWords={onWords} />
      <Approvals />
      <SpendingLimits />
    </>
  ) : (
    <FinishBackup kind={kind} onWords={onWords} />
  );
}

/** The runner's vault, and the simulated balances while in Simulation mode. */
export function WalletsTab(): ReactElement {
  const simulation = useUi((state) => state.mode === "simulation");
  const connected = useRunner((state) => state.connection.state === "connected");
  const mainnet = useRunner(
    (state) =>
      state.mainnetKeystore !== undefined && vaultOfChain(state.balanceChain) === "mainnet",
  );
  // Held here, above the vault states: creating a vault changes its state while the words show.
  // Local state only, dropped as soon as the backup is checked.
  const [shown, setShown] = useState<{ words: string[]; vault: VaultActions }>();
  const check = useRunner(
    (state) =>
      (shown?.vault.kind === "mainnet" ? state.mainnetKeystore : state.keystore)?.backupCheck ??
      NO_POSITIONS,
  );
  if (shown !== undefined) {
    // Nothing else beside the words.
    return (
      <BackupWords
        words={shown.words}
        vault={shown.vault}
        check={check}
        onDone={() => {
          setShown(undefined);
        }}
      />
    );
  }
  return (
    <div className="space-y-4">
      <RunnerWallets
        onWords={(words, vault) => {
          setShown({ words, vault });
        }}
      />
      {/* Never play money below real money. */}
      {(simulation || !connected) && !mainnet && <SimulatedWallets />}
      {connected && <SessionControls />}
    </div>
  );
}
