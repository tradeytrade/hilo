import {
  exchangeOn,
  formatUnits,
  nativeToken,
  noExchangeMessage,
  requireNetwork,
  scaledCoins,
  vaultOfNetwork,
  versionOf,
} from "@hilo/graph";
import { Button } from "@hilo/ui";
import { clsx } from "clsx";
import { useState, type ReactElement, type ReactNode } from "react";
import { useDocStore } from "../../document/doc-store";
import { openScript, saveNow, useSession } from "../../persistence/script-session";
import { NetworkIcon } from "../../networks/network-icon";
import { homeChain, scriptNetwork } from "../../networks/script-network";
import { runPlace } from "../../run/run-place";
import { useRunner } from "../../runner/runner-store";
import {
  createSchedule,
  deleteSchedule,
  pauseSchedule,
  renewSchedule,
  sendTestNotification,
  useSchedules,
  type GrantRequest,
  type ScheduleView,
} from "../../runner/schedules-store";
import { useUi } from "../../ui-store";
import { resumePaused } from "../../runner/auto-signing-store";
import { passwordOf } from "../../runner/vault-names";
import { hoursText } from "../auto-signing/rule-text";
import { useNow } from "../auto-signing/use-now";
import { runsCovered } from "./runs-covered";
import { describeSchedule } from "../../document/cron-presets";

const FIELD = "h-8 w-full rounded-md border border-line bg-field px-2";
const LABEL = "mb-1 block text-xs text-muted";
const TRIGGERS = new Set(["trigger.schedule", "trigger.onBalanceChange"]);
const HOURS = [1, 6, 12, 24, 72, 168, 720] as const;

const when = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function Section({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section aria-label={title} className="space-y-1.5 border-b border-line pb-3">
      <h3 className="text-xs font-semibold tracking-wide text-muted uppercase">{title}</h3>
      {children}
    </section>
  );
}

function Notifications(): ReactElement {
  const telegram = useSchedules((state) => state.telegram);
  const [result, setResult] = useState<{ ok: boolean; text: string } | undefined>();
  return (
    <Section title="Notifications">
      {telegram === true ? (
        <>
          <p className="text-xs">
            Telegram is set up: scheduled runs that fail or pause, and the kill switch, are sent
            there, with every Notify block.
          </p>
          <Button
            onClick={() => {
              setResult(undefined);
              sendTestNotification().then(
                () => {
                  setResult({ ok: true, text: "Sent. Check your Telegram chat." });
                },
                (error: unknown) => {
                  setResult({ ok: false, text: message(error) });
                },
              );
            }}
          >
            Send a test message
          </Button>
          {result === undefined ? null : (
            <p role="status" className={clsx("text-xs", result.ok ? "text-ok" : "text-danger")}>
              {result.text}
            </p>
          )}
        </>
      ) : (
        <p className="text-xs text-muted">
          Telegram is not set up. Add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to .env (see
          .env.example) and restart the runner. Until then, Notify blocks only write to the console.
        </p>
      )}
    </Section>
  );
}

/** Schedules the open script, with a grant the vault password approves (ADR-0019). */
function ScheduleThisScript({ scheduled }: { scheduled: readonly ScheduleView[] }): ReactElement {
  const doc = useDocStore((state) => state.doc);
  const network = scriptNetwork(doc);
  const { family } = requireNetwork(network);
  const allWallets = useRunner((state) => state.wallets);
  const mode = useUi((state) => state.mode);
  const triggers = doc.nodes.filter((node) => TRIGGERS.has(node.type));
  const free = triggers.filter(
    (node) => !scheduled.some((s) => s.scriptId === doc.id && s.triggerId === node.id),
  );
  const [triggerId, setTriggerId] = useState("");
  const versions = (["fork", "testnet", "mainnet"] as const).filter(
    (option) => versionOf(network, option) !== undefined,
  );
  const [chosenVersion, setVersion] = useState<ScheduleView["mode"]>(
    mode === "simulation" ? "fork" : mode,
  );
  const version = versions.includes(chosenVersion) ? chosenVersion : "testnet";
  const chain = versionOf(network, version) ?? homeChain(network);
  const vault = vaultOfNetwork(version);
  const wallets = allWallets.filter((wallet) => wallet.family === family && wallet.vault === vault);
  const coin = nativeToken(chain).symbol;
  const exchange = exchangeOn(chain);
  const [walletId, setWalletId] = useState("");
  // Until something is typed: amounts that mean something in the network's coin.
  const [typedPerTx, setPerTx] = useState<string | undefined>();
  const [typedTotal, setTotal] = useState<string | undefined>();
  const perTx = typedPerTx ?? scaledCoins(requireNetwork(network), 0.01);
  const total = typedTotal ?? scaledCoins(requireNetwork(network), 0.05);
  const [token, setToken] = useState<{ address: string; perTx: string; total: string }>({
    address: "",
    perTx: "",
    total: "",
  });
  const [ownWallets, setOwnWallets] = useState(true);
  const [others, setOthers] = useState("");
  const [swaps, setSwaps] = useState(false);
  const [chosenHours, setHours] = useState<number>();
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const now = useNow();

  if (triggers.length === 0) {
    return (
      <Section title="Schedule this script">
        <p className="text-xs text-muted">
          Add a Schedule or On Balance Change block to run this script on its own.
        </p>
      </Section>
    );
  }
  if (free.length === 0) {
    return (
      <Section title="Schedule this script">
        <p className="text-xs text-muted">This script&apos;s triggers are scheduled below.</p>
      </Section>
    );
  }
  const chosenTrigger = free.find((node) => node.id === triggerId) ?? free[0];
  const chosenWallet = wallets.find((wallet) => wallet.id === walletId) ?? wallets[0];
  const hours = chosenHours ?? (vault === "mainnet" ? 12 : 24);
  const covered = runsCovered(chosenTrigger, now, hours);

  const submit = async (): Promise<void> => {
    if (chosenTrigger === undefined || chosenWallet === undefined) {
      setProblem("Create a wallet first (Wallets tab).");
      return;
    }
    const budgets: GrantRequest["budgets"] = [
      { token: "native", perTx, total },
      ...(token.address.trim() === ""
        ? []
        : [{ token: token.address.trim(), perTx: token.perTx, total: token.total }]),
    ];
    const grant: GrantRequest = {
      walletId: chosenWallet.id,
      budgets,
      recipients: others
        .split(/[\s,]+/)
        .map((address) => address.trim())
        .filter((address) => address !== ""),
      ownWallets,
      swaps: swaps && exchange !== undefined,
      hours,
    };
    // The runner runs the script as saved there, on this network.
    useDocStore.getState().moveTo(chain);
    await saveNow();
    if (useSession.getState().storage !== "runner") {
      throw new Error("The script could not be saved to the runner. Connect to it first.");
    }
    const shown = useDocStore.getState().doc;
    await createSchedule(shown.id, chosenTrigger.id, grant, password, shown);
  };

  return (
    <Section title="Schedule this script">
      <form
        aria-label="Schedule this script"
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          setBusy(true);
          setProblem(undefined);
          submit()
            .then(() => {
              setPassword("");
            })
            .catch((error: unknown) => {
              setProblem(message(error));
              setPassword("");
            })
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        <p className="text-xs text-muted">
          The runner signs this script&apos;s transactions without asking, within these limits,
          until the grant ends. Editing the script, locking the vault by hand, the kill switch or a
          restart pause it.
        </p>
        {free.length > 1 && (
          <label className="block">
            <span className={LABEL}>Trigger</span>
            <select
              className={FIELD}
              value={chosenTrigger?.id}
              onChange={(event) => {
                setTriggerId(event.target.value);
              }}
            >
              {free.map((node) => (
                <option key={node.id} value={node.id}>
                  {node.type === "trigger.schedule" ? "Schedule" : "On Balance Change"} ({node.id})
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={LABEL}>Network</span>
            <select
              className={FIELD}
              value={version}
              onChange={(event) => {
                setVersion(event.target.value as ScheduleView["mode"]);
              }}
            >
              {versions.map((option) => (
                <option key={option} value={option}>
                  {runPlace(option, network).short}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={LABEL}>Signs as</span>
            <select
              className={FIELD}
              value={chosenWallet?.id ?? ""}
              onChange={(event) => {
                setWalletId(event.target.value);
              }}
            >
              {wallets.map((wallet) => (
                <option key={wallet.id} value={wallet.id}>
                  {wallet.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        <fieldset className="grid grid-cols-2 gap-2">
          <legend className={LABEL}>{coin} it may spend</legend>
          <label>
            <span className={LABEL}>Per transaction</span>
            <input
              inputMode="decimal"
              className={FIELD}
              value={perTx}
              onChange={(event) => {
                setPerTx(event.target.value);
              }}
            />
          </label>
          <label>
            <span className={LABEL}>In total</span>
            <input
              inputMode="decimal"
              className={FIELD}
              value={total}
              onChange={(event) => {
                setTotal(event.target.value);
              }}
            />
          </label>
        </fieldset>
        <p className="text-xs text-muted">
          The total also pays network fees
          {family === "solana" ? ", and the rent of token accounts it opens" : ""}.
        </p>
        <details>
          <summary className="cursor-pointer text-xs text-muted">A token it may spend too</summary>
          <div className="mt-1.5 space-y-1.5">
            <label className="block">
              <span className={LABEL}>Token address</span>
              <input
                className={`${FIELD} font-mono text-xs`}
                value={token.address}
                onChange={(event) => {
                  setToken({ ...token, address: event.target.value });
                }}
              />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label>
                <span className={LABEL}>Per transaction</span>
                <input
                  inputMode="decimal"
                  className={FIELD}
                  value={token.perTx}
                  onChange={(event) => {
                    setToken({ ...token, perTx: event.target.value });
                  }}
                />
              </label>
              <label>
                <span className={LABEL}>In total</span>
                <input
                  inputMode="decimal"
                  className={FIELD}
                  value={token.total}
                  onChange={(event) => {
                    setToken({ ...token, total: event.target.value });
                  }}
                />
              </label>
            </div>
          </div>
        </details>
        <label className="flex items-center gap-1.5 text-xs">
          <input
            type="checkbox"
            className="accent-brand"
            checked={ownWallets}
            onChange={(event) => {
              setOwnWallets(event.target.checked);
            }}
          />
          It may send to my own wallets
        </label>
        <label className="block">
          <span className={LABEL}>Other recipients (one address per line)</span>
          <textarea
            rows={2}
            className="w-full rounded-md border border-line bg-field px-2 py-1 font-mono text-xs"
            value={others}
            onChange={(event) => {
              setOthers(event.target.value);
            }}
          />
        </label>
        <label className="flex items-center gap-1.5 text-xs">
          <input
            type="checkbox"
            className="accent-brand"
            checked={swaps && exchange !== undefined}
            disabled={exchange === undefined}
            onChange={(event) => {
              setSwaps(event.target.checked);
            }}
          />
          {exchange === undefined
            ? noExchangeMessage(chain)
            : family === "solana"
              ? `It may swap through ${exchange}`
              : `It may swap on ${exchange} (and approve its router for the exact amount)`}
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className={LABEL}>For</span>
            <select
              className={FIELD}
              value={hours}
              onChange={(event) => {
                setHours(Number(event.target.value));
              }}
            >
              {HOURS.map((value) => (
                <option key={value} value={value}>
                  {hoursText(value)}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={LABEL}>{passwordOf(vault)}</span>
            <input
              type="password"
              autoComplete="current-password"
              className={FIELD}
              value={password}
              onChange={(event) => {
                setPassword(event.target.value);
              }}
            />
          </label>
        </div>
        {covered !== undefined && (
          <p
            aria-label="Runs covered"
            className={clsx("text-xs", covered.count < 2 ? "text-warn" : "text-muted")}
          >
            {covered.count === 0
              ? `Covers no run: the next is on ${when.format(covered.next)}.`
              : `Covers ${covered.more ? "more than " : ""}${String(covered.count)} run${covered.count === 1 ? "" : "s"}${covered.last === undefined ? "" : `, the last on ${when.format(covered.last)}`}.`}
          </p>
        )}
        {problem === undefined ? null : (
          <p role="alert" className="text-xs text-danger">
            {problem}
          </p>
        )}
        <Button type="submit" variant="primary" disabled={busy || password === ""}>
          Schedule it
        </Button>
      </form>
    </Section>
  );
}

function units(raw: string, decimals: number): string {
  return formatUnits(BigInt(raw), decimals);
}

function ScheduleCard({ schedule }: { schedule: ScheduleView }): ReactElement {
  const wallets = useRunner((state) => state.wallets);
  // Renewing approves the script you see, so it must be the open one.
  const isOpen = useDocStore((state) => state.doc.id === schedule.scriptId);
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const act = (action: () => Promise<void>): void => {
    setBusy(true);
    setProblem(undefined);
    action()
      .catch((error: unknown) => {
        setProblem(message(error));
      })
      .finally(() => {
        setPassword("");
        setBusy(false);
      });
  };
  const watched = wallets.find((wallet) => wallet.address === schedule.watch?.address)?.label;
  const signer = wallets.find((wallet) => wallet.id === schedule.request.walletId)?.label;
  const active = schedule.state === "active";
  const vault = vaultOfNetwork(schedule.mode);
  const telegram = useSchedules((state) => state.telegram);
  const place = runPlace(schedule.mode, schedule.network);
  const what =
    schedule.kind === "cron"
      ? `${describeSchedule(schedule.cron)} (${schedule.timezone})`
      : `When ${watched ?? schedule.watch?.address ?? "the wallet"}'s ${schedule.watch?.token.symbol ?? ""} balance changes (looked at every ${String(schedule.watch?.pollSeconds ?? 60)} s)`;

  return (
    <li
      aria-label={`Schedule of ${schedule.scriptName}`}
      className="space-y-1 rounded-md bg-panel-2 p-2.5 text-xs"
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-semibold">{schedule.scriptName}</span>
        <span
          role="status"
          className={clsx(
            "rounded-full border border-current px-2",
            active ? "text-ok" : "text-warn",
          )}
        >
          {active ? "Active" : "Paused"}
        </span>
      </div>
      <p>
        {what} ·{" "}
        <span className="inline-flex items-center gap-1 align-bottom">
          <NetworkIcon network={schedule.network} />
          <span data-place={schedule.mode} className={place.text}>
            {place.short}
          </span>
        </span>
      </p>
      {vault === "mainnet" && telegram === false && (
        <p className="text-muted">No message is sent when it runs: Telegram is not set up.</p>
      )}
      {!active && schedule.pausedReason !== undefined && (
        <p className="text-warn">{schedule.pausedReason}</p>
      )}
      {active && schedule.next.length > 0 && (
        <p className="text-muted">
          Next: {schedule.next.map((time) => when.format(time)).join(" · ")}
        </p>
      )}
      {schedule.lastRun !== undefined && (
        <p className={schedule.lastRun.status === "failed" ? "text-danger" : "text-muted"}>
          Last run {when.format(schedule.lastRun.at)}: {schedule.lastRun.status}
          {schedule.lastRun.message === undefined ? "" : ` (${schedule.lastRun.message})`}
        </p>
      )}
      {schedule.missed.count > 0 && (
        <p className="text-warn" aria-label="Missed runs">
          Missed {String(schedule.missed.count)} time{schedule.missed.count === 1 ? "" : "s"}
          {schedule.missed.recent.length > 0
            ? `, last ${when.format(schedule.missed.recent.at(-1) ?? 0)}`
            : ""}
        </p>
      )}
      {schedule.grant !== undefined && (
        <div className="text-muted" aria-label="Grant">
          Signs as {signer ?? schedule.grant.address} until {when.format(schedule.grant.expiresAt)}.{" "}
          {schedule.grant.budgets.map((budget) => (
            <span key={budget.token} className="block">
              {budget.symbol}: {units(budget.spent, budget.decimals)} of{" "}
              {units(budget.total, budget.decimals)} used ({units(budget.perTx, budget.decimals)}{" "}
              per transaction)
            </span>
          ))}
        </div>
      )}
      {problem === undefined ? null : (
        <p role="alert" className="text-danger">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-end gap-2 pt-1">
        {active ? (
          <Button
            disabled={busy}
            onClick={() => {
              act(() => pauseSchedule(schedule.id));
            }}
          >
            Pause
          </Button>
        ) : !schedule.resumable && !isOpen ? (
          <Button
            disabled={busy}
            onClick={() => {
              act(() => openScript(schedule.scriptId));
            }}
          >
            Open the script to renew it
          </Button>
        ) : (
          <form
            className="flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              act(async () => {
                if (schedule.resumable) {
                  await resumePaused(vault, { rules: [], schedules: [schedule.id] }, password);
                  return;
                }
                await saveNow();
                await renewSchedule(schedule.id, password, useDocStore.getState().doc);
              });
            }}
          >
            <label>
              <span className={LABEL}>{passwordOf(vault)}</span>
              <input
                type="password"
                autoComplete="current-password"
                className={`${FIELD} w-36`}
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                }}
              />
            </label>
            <Button type="submit" variant="primary" disabled={busy || password === ""}>
              {schedule.resumable ? "Resume" : "Renew"}
            </Button>
          </form>
        )}
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => {
            act(() => deleteSchedule(schedule.id));
          }}
        >
          Delete
        </Button>
      </div>
    </li>
  );
}

export function SchedulesTab(): ReactElement {
  const connected = useRunner((state) => state.connection.state === "connected");
  const schedules = useSchedules((state) => state.schedules);
  if (!connected) {
    return (
      <p className="text-xs text-muted">
        Schedules run in the runner. Connect to it first: open the link it printed.
      </p>
    );
  }
  return (
    <div className="space-y-3">
      <ScheduleThisScript scheduled={schedules} />
      <Section title="Schedules">
        {schedules.length === 0 ? (
          <p className="text-xs text-muted">Nothing is scheduled.</p>
        ) : (
          <ul aria-label="Schedules" className="space-y-2">
            {schedules.map((schedule) => (
              <ScheduleCard key={schedule.id} schedule={schedule} />
            ))}
          </ul>
        )}
      </Section>
      <Notifications />
    </div>
  );
}
