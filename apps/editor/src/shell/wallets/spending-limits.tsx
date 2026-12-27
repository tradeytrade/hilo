import { STABLECOINS, vaultOfChain } from "@hilo/graph";
import { Button } from "@hilo/ui";
import { useEffect, useState, type ReactElement } from "react";
import { runnerFetch } from "../../runner/client";
import { shortAmount } from "../../document/short-amount";
import { passwordOf } from "../../runner/vault-names";
import { useRunner } from "../../runner/runner-store";
import { useUi } from "../../ui-store";
import { PRESETS } from "./limit-presets-text";

interface LimitView {
  readonly token: string;
  readonly symbol: string;
  readonly perTx: string;
  readonly perDay: string;
  /** Mainnet: up to this a click approves; above it, the password. Null elsewhere. */
  readonly passwordAbove?: string | null;
  readonly isDefault: boolean;
  /** What each wallet spent in the last 24 hours (only wallets that spent some). */
  readonly spent: readonly {
    readonly walletId: string;
    readonly label: string;
    readonly amount: string;
  }[];
}

const FIELD = "h-8 w-full rounded-md border border-line bg-field px-2";

const passwordFor = (chain: string): string => passwordOf(vaultOfChain(chain) ?? "development");

/**
 * Spending limits of the network the balances show. Within them a click approves a transaction;
 * above them, or for a token without a limit, the vault password is needed. Changing a limit needs
 * the password too (ADR-0019). On mainnet a click only approves small amounts (ADR-0028).
 */
export function SpendingLimits(): ReactElement {
  const chain = useRunner((state) => state.balanceChain);
  const preset = useRunner((state) => state.mainnetLimits);
  const mainnet = vaultOfChain(chain) === "mainnet";
  const unlimited = mainnet && preset === "none";
  const [limits, setLimits] = useState<readonly LimitView[]>([]);
  const [version, setVersion] = useState(0);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState<LimitView | undefined>();

  useEffect(() => {
    let current = true;
    runnerFetch<{ limits: LimitView[] }>(`/api/v1/limits?chain=${encodeURIComponent(chain)}`).then(
      (answer) => {
        if (current) {
          setLimits(answer.limits);
        }
      },
      () => {
        if (current) {
          setLimits([]);
        }
      },
    );
    return () => {
      current = false;
    };
  }, [chain, version, preset]);

  return (
    <section aria-label="Spending limits" className="space-y-1.5">
      <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">Spending limits</h3>
      <ul className="space-y-1">
        {limits.map((limit) => (
          <li key={limit.token} aria-label={`${limit.symbol} limit`} className="text-xs">
            <div className="flex justify-between gap-2">
              <span>
                {limit.symbol}
                {limit.isDefault ? <span className="text-muted"> (default)</span> : null}
              </span>
              <span className="text-muted">
                {limit.perTx} per transaction · {limit.perDay} per 24 h
              </span>
            </div>
            {typeof limit.passwordAbove === "string" && (
              <div className="text-muted">Asks for the password above {limit.passwordAbove}</div>
            )}
            {limit.spent.map((spent) => (
              <div key={spent.walletId} className="text-muted">
                {spent.label} spent {shortAmount(spent.amount)} of {limit.perDay} in the last 24 h
              </div>
            ))}
            {limit.isDefault || removing !== undefined ? null : (
              <button
                type="button"
                className="text-muted underline hover:text-ink"
                onClick={() => {
                  setRemoving(limit);
                }}
              >
                Remove the {limit.symbol} limit
              </button>
            )}
          </li>
        ))}
      </ul>
      {removing === undefined ? null : (
        <RemoveLimit
          chain={chain}
          limit={removing}
          onDone={() => {
            setRemoving(undefined);
            setVersion((value) => value + 1);
          }}
        />
      )}
      <p className="text-xs text-muted">
        {unlimited
          ? "No limits on mainnet: one click sends any amount. A limit you add here still counts."
          : "Tokens without a limit always ask for your vault password."}
        {mainnet && !unlimited
          ? " Each limit counts per wallet and per network, so several wallets can spend several times as much."
          : ""}
      </p>
      {editing ? (
        <LimitForm
          chain={chain}
          onDone={() => {
            setEditing(false);
            setVersion((value) => value + 1);
          }}
        />
      ) : (
        <Button
          onClick={() => {
            setEditing(true);
          }}
        >
          Change a limit
        </Button>
      )}
      {mainnet && (
        <button
          type="button"
          className="block text-xs text-muted underline hover:text-ink"
          onClick={() => {
            useUi.setState({ settings: true });
          }}
        >
          Mainnet limits: {PRESETS[preset].label}. Change in Settings
        </button>
      )}
    </section>
  );
}

function RemoveLimit({
  chain,
  limit,
  onDone,
}: {
  readonly chain: string;
  readonly limit: LimitView;
  readonly onDone: () => void;
}): ReactElement {
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  return (
    <form
      aria-label={`Remove the ${limit.symbol} limit`}
      className="space-y-2 rounded-md bg-panel-2 p-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setProblem(undefined);
        runnerFetch("/api/v1/limits", {
          method: "DELETE",
          body: { chain, token: limit.token, password },
        }).then(onDone, (error: unknown) => {
          setProblem(error instanceof Error ? error.message : String(error));
          setPassword("");
          setBusy(false);
        });
      }}
    >
      <p className="text-xs">
        {limit.token === "native"
          ? `${limit.symbol} goes back to the default limit.`
          : `Every ${limit.symbol} transaction will ask for your ${passwordFor(chain).toLowerCase()}.`}
      </p>
      <label className="block">
        <span className="mb-1 block text-xs text-muted">{passwordFor(chain)}</span>
        <input
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
          }}
          className={FIELD}
        />
      </label>
      {problem === undefined ? null : (
        <p role="alert" className="text-xs text-danger">
          {problem}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={busy || password === ""}>
          Remove limit
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function LimitForm({
  chain,
  onDone,
}: {
  readonly chain: string;
  readonly onDone: () => void;
}): ReactElement {
  const [token, setToken] = useState("native");
  const [perTx, setPerTx] = useState("");
  const [perDay, setPerDay] = useState("");
  const [passwordAbove, setPasswordAbove] = useState("");
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const mainnet = vaultOfChain(chain) === "mainnet";
  const stable = Object.entries(STABLECOINS).find(([key]) => key === chain)?.[1];

  return (
    <form
      aria-label="Change a limit"
      className="space-y-2 rounded-md bg-panel-2 p-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        setBusy(true);
        setProblem(undefined);
        runnerFetch("/api/v1/limits", {
          method: "PUT",
          body: {
            chain,
            token: token.trim(),
            perTx,
            perDay,
            password,
            ...(passwordAbove.trim() === "" ? {} : { passwordAbove }),
          },
        }).then(onDone, (error: unknown) => {
          setProblem(error instanceof Error ? error.message : String(error));
          setPassword("");
          setBusy(false);
        });
      }}
    >
      <label className="block">
        <span className="mb-1 block text-xs text-muted">
          Token: &quot;native&quot; for the network&apos;s coin, or a token address
        </span>
        <input
          value={token}
          onChange={(event) => {
            setToken(event.target.value);
          }}
          className={`${FIELD} font-mono text-xs`}
        />
      </label>
      {stable !== undefined && stable.address !== "native" && (
        <button
          type="button"
          className="text-xs text-muted underline hover:text-ink"
          onClick={() => {
            setToken(stable.address);
          }}
        >
          Use {stable.symbol}
        </button>
      )}
      <div className="grid grid-cols-2 gap-2">
        <label className="block">
          <span className="mb-1 block text-xs text-muted">Per transaction</span>
          <input
            inputMode="decimal"
            value={perTx}
            onChange={(event) => {
              setPerTx(event.target.value);
            }}
            className={FIELD}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-muted">Per 24 hours</span>
          <input
            inputMode="decimal"
            value={perDay}
            onChange={(event) => {
              setPerDay(event.target.value);
            }}
            className={FIELD}
          />
        </label>
      </div>
      {mainnet && (
        <label className="block">
          <span className="mb-1 block text-xs text-muted">Ask for the password above</span>
          <input
            inputMode="decimal"
            placeholder="A fifth of the limit per transaction"
            value={passwordAbove}
            onChange={(event) => {
              setPasswordAbove(event.target.value);
            }}
            className={FIELD}
          />
        </label>
      )}
      <label className="block">
        <span className="mb-1 block text-xs text-muted">{passwordFor(chain)}</span>
        <input
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
          }}
          className={FIELD}
        />
      </label>
      {problem === undefined ? null : (
        <p role="alert" className="text-xs text-danger">
          {problem}
        </p>
      )}
      <div className="flex gap-2">
        <Button
          type="submit"
          variant="primary"
          disabled={busy || perTx === "" || perDay === "" || password === ""}
        >
          Save limit
        </Button>
        <Button variant="ghost" disabled={busy} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
