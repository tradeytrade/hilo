import type { ExecutionMode } from "@hilo/engine";
import {
  decodeValue,
  findChain,
  formatUnits,
  networkOfChain,
  vaultOfChain,
  type ChainFamily,
  type VaultKind,
  type ChainKey,
  type Json,
  type NetworkKey,
} from "@hilo/graph";
import { create } from "zustand";
import { homeChain } from "../networks/script-network";
import { forgetRunnerRuns, log } from "../run/run-store";
import { RunnerRequestError, runnerFetch } from "./client";
import {
  confirmationAsked,
  confirmationClosed,
  loadConfirmations,
  transactionChanged,
} from "./confirm-store";
import { runnerProvesSession } from "./runner-proof";
import { loadSchedules } from "./schedules-store";
import { claimSession, forgetSession, readSession, takePendingCode } from "./session";
import type {
  Balance,
  HubMessage,
  KeystoreStatus,
  KillSwitchView,
  LimitPreset,
  MainnetView,
  RunnerChain,
  ResetBalance,
  ResetPreview,
  RunnerWallet,
  Session,
  ArchivedWallet,
} from "./types";
import { shortAmount } from "../document/short-amount";

export type Connection =
  | { readonly state: "checking" }
  | { readonly state: "offline"; readonly reason: string }
  /** No session in this tab: it needs a link the runner printed. `reason` says why, if known. */
  | { readonly state: "needs-link"; readonly reason?: string }
  | { readonly state: "connected"; readonly version: string; readonly mainnetEnabled: boolean };

interface RunnerState {
  readonly connection: Connection;
  /** The development vault. */
  readonly keystore: KeystoreStatus | undefined;
  /** The mainnet vault; undefined while mainnet is off. */
  readonly mainnetKeystore: KeystoreStatus | undefined;
  /** Mainnet was turned on before: its notice is shown the first time only. */
  readonly mainnetNoticeSeen: boolean;
  readonly mainnetLimits: LimitPreset;
  readonly wallets: readonly RunnerWallet[];
  /** Wallets removed from Hilo, newest removal first (ADR-0025). */
  readonly archivedWallets: readonly ArchivedWallet[];
  /** The wallet lists were read from the runner: a wallet in neither does not exist. */
  readonly walletsKnown: boolean;
  readonly chains: readonly RunnerChain[];
  /** The network whose balances the wallet panel shows. */
  readonly balanceChain: string;
  readonly balances: ReadonlyMap<string, string>;
  /** The tokens each wallet holds, formatted: all of them on Solana, the stablecoin on EVM. */
  readonly tokenBalances: ReadonlyMap<string, readonly string[]>;
  readonly balanceError: string | undefined;
  /** Balances are being read: a wallet with none yet shows a placeholder, not "—". */
  readonly balancesLoading: boolean;
  /** When the shown network's RPC last refused a request for going too fast (ms), if lately. */
  readonly rpcLimitedAt: number | undefined;
  /** The local forks that answer now; undefined until the runner was asked. */
  readonly runningForks: ReadonlySet<string> | undefined;
  /** Undefined until the runner says; the button only shows once it has. */
  readonly killSwitch: KillSwitchView | undefined;
}

export const useRunner = create<RunnerState>(() => ({
  connection: { state: "checking" },
  keystore: undefined,
  mainnetKeystore: undefined,
  mainnetNoticeSeen: false,
  mainnetLimits: "careful",
  wallets: [],
  archivedWallets: [],
  walletsKnown: false,
  chains: [],
  balanceChain: "anvil-base-fork",
  balances: new Map(),
  tokenBalances: new Map(),
  balanceError: undefined,
  balancesLoading: false,
  rpcLimitedAt: undefined,
  runningForks: undefined,
  killSwitch: undefined,
}));

/** One shared empty list, so selectors that fall back to it return the same value every time. */
export const NO_POSITIONS: readonly number[] = [];

/** Listeners for run events coming from the runner. */
const runListeners = new Set<(message: Extract<HubMessage, { type: "run" }>) => void>();

export function onRunnerRun(
  listener: (message: Extract<HubMessage, { type: "run" }>) => void,
): () => void {
  runListeners.add(listener);
  return () => {
    runListeners.delete(listener);
  };
}

/** Listeners told when a connection is ready, e.g. to switch saving to the runner. */
const connectListeners = new Set<() => void>();

export function onRunnerConnected(listener: () => void): () => void {
  connectListeners.add(listener);
  return () => {
    connectListeners.delete(listener);
  };
}

export function isConnected(): boolean {
  return useRunner.getState().connection.state === "connected";
}

let socket: WebSocket | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;
let stopped = false;
/** Bumped by every connect and disconnect, so a superseded attempt opens no socket. */
let attempt = 0;

function setKeystore(status: KeystoreStatus): void {
  const { keystore, mainnetKeystore } = useRunner.getState();
  const mainnet = status.kind === "mainnet";
  const before = mainnet ? mainnetKeystore : keystore;
  useRunner.setState(mainnet ? { mainnetKeystore: status } : { keystore: status });
  if (before?.state === "unlocked" && status.state === "locked") {
    log({ tone: "info", text: `The ${mainnet ? "mainnet " : ""}vault is locked.` });
  }
}

/** Mainnet was turned on or off, or its limits changed, here or in another tab. */
function applyMainnet(view: MainnetView): void {
  const { connection, balanceChain } = useRunner.getState();
  useRunner.setState({
    mainnetKeystore: view.mainnetKeystore ?? undefined,
    mainnetNoticeSeen: view.mainnetNoticeSeen,
    mainnetLimits: view.mainnetLimits,
  });
  if (connection.state !== "connected" || connection.mainnetEnabled === view.mainnetEnabled) {
    return;
  }
  useRunner.setState({ connection: { ...connection, mainnetEnabled: view.mainnetEnabled } });
  log({ tone: "info", text: `Mainnet is ${view.mainnetEnabled ? "on" : "off"}.` });
  if (!view.mainnetEnabled && vaultOfChain(balanceChain) === "mainnet") {
    setBalanceChain(homeChain(networkOfChain(balanceChain)?.key ?? "base"));
  }
  void Promise.all([refreshWallets(), refreshChains()]).catch(() => undefined);
}

/** Turns mainnet on or off in the runner. Turning it off locks its vault. */
export async function setMainnet(enabled: boolean): Promise<void> {
  applyMainnet(
    await runnerFetch<MainnetView>("/api/v1/mainnet", { method: "PUT", body: { enabled } }),
  );
}

/** Chooses mainnet's limits as a whole. The runner checks the mainnet vault's password. */
export async function setMainnetLimits(preset: LimitPreset, password: string): Promise<void> {
  await proveRunner();
  applyMainnet(
    await runnerFetch<MainnetView>("/api/v1/limits/preset", {
      method: "PUT",
      body: { preset, password },
    }),
  );
}

/** Where something happened, for the console line about it. Nothing for an unknown network. */
function placeOf(chain: string | undefined): [ExecutionMode?, NetworkKey?] {
  const found = chain === undefined ? undefined : findChain(chain);
  const network = found === undefined ? undefined : networkOfChain(found.key);
  return found === undefined || network === undefined ? [] : [found.network, network.key];
}

async function openEvents(mine: number): Promise<void> {
  const { ticket } = await runnerFetch<{ ticket: string }>("/api/v1/ws-ticket", { method: "POST" });
  if (mine !== attempt) {
    return;
  }
  const scheme = window.location.protocol === "https:" ? "wss" : "ws";
  const next = new WebSocket(`${scheme}://${window.location.host}/api/v1/events?ticket=${ticket}`);
  // Only one socket listens: two connects in a row (e.g. React's double effects) must not deliver
  // every event twice.
  const previous = socket;
  socket = next;
  previous?.close();
  next.onmessage = ({ data }: MessageEvent<string>) => {
    if (socket !== next) {
      return;
    }
    const message = JSON.parse(data) as HubMessage;
    switch (message.type) {
      case "keystore":
        setKeystore(message.status);
        break;
      case "confirm":
        confirmationAsked(message.request);
        break;
      case "confirm-closed":
        confirmationClosed(message.id);
        break;
      case "tx":
        transactionChanged();
        refreshBalancesSoon();
        break;
      case "wallets":
        void refreshWallets().catch(() => undefined);
        break;
      case "vault-reset":
        forgetRunnerRuns();
        transactionChanged();
        void loadSchedules().catch(() => undefined);
        void refreshWallets().catch(() => undefined);
        useRunner.setState({ balances: new Map(), tokenBalances: new Map() });
        log({
          tone: "info",
          text: "The development vault was reset. Create a new one in Wallets.",
        });
        break;
      case "notice":
        log({ tone: message.level, text: message.message }, ...placeOf(message.chain));
        transactionChanged();
        break;
      case "schedules":
        void loadSchedules().catch(() => undefined);
        break;
      case "kill-switch":
        useRunner.setState({ killSwitch: message.state });
        if (message.state.on) {
          log({ tone: "error", text: `■ Kill switch on: ${message.state.reason ?? ""}` });
        } else {
          log({ tone: "info", text: "Kill switch reset: runs and signing are allowed again." });
        }
        break;
      case "mainnet":
        applyMainnet(message);
        break;
      case "run":
        runListeners.forEach((listener) => {
          listener(message);
        });
        break;
    }
  };
  next.onclose = () => {
    if (socket === next && !stopped) {
      scheduleReconnect();
    }
  };
}

function scheduleReconnect(delay = 3_000): void {
  clearTimeout(retry);
  retry = setTimeout(() => void connectRunner(), delay);
}

const SESSION_ENDED =
  "This tab's runner session has ended. Open the newest link the runner printed.";

const IMPOSTOR =
  "Something other than the runner answers on its port, so Hilo sent it nothing. Stop that program and start the runner again.";

/** Before sending a secret: the runner must still be the real one. */
async function proveRunner(): Promise<void> {
  const session = readSession();
  if (session === undefined || (await runnerProvesSession(session)) !== "proven") {
    throw new RunnerRequestError(0, IMPOSTOR);
  }
}

/** Ends this tab's session at the runner and forgets it here. */
export async function disconnectTab(): Promise<void> {
  try {
    await runnerFetch("/api/v1/session", { method: "DELETE" });
  } catch {
    // Forgotten here either way; the runner ends unused sessions after 7 days.
  }
  forgetSession();
  disconnectRunner();
  useRunner.setState({
    connection: { state: "needs-link" },
    wallets: [],
    walletsKnown: false,
    keystore: undefined,
    mainnetKeystore: undefined,
  });
}

/**
 * Ends every other tab's session at the runner (one that may have been copied, say). Needs the
 * vault password. Returns how many ended.
 */
export async function endOtherSessions(password: string): Promise<number> {
  await proveRunner();
  const { ended } = await runnerFetch<{ ended: number }>("/api/v1/session/end-others", {
    method: "POST",
    body: { password },
  });
  return ended;
}

/** Stops every run and all signing in the runner, at once. Needs no password, on purpose. */
export async function pressKillSwitch(): Promise<void> {
  useRunner.setState({
    killSwitch: await runnerFetch<KillSwitchView>("/api/v1/kill-switch", {
      method: "POST",
      body: {},
    }),
  });
}

/** Turns the kill switch off again. The runner checks the vault password. */
export async function resetKillSwitch(password: string): Promise<void> {
  await proveRunner();
  useRunner.setState({
    killSwitch: await runnerFetch<KillSwitchView>("/api/v1/kill-switch/reset", {
      method: "POST",
      body: { password },
    }),
  });
}

let claiming: Promise<string | undefined> | undefined;

/**
 * Exchanges the code from the address bar, once, however many connects run at the same time (React
 * runs effects twice in development). Resolves to the runner's refusal, if any.
 */
function claimPendingCode(): Promise<string | undefined> {
  const code = takePendingCode();
  if (code !== undefined) {
    claiming = claimSession(code).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
  }
  return claiming ?? Promise.resolve(undefined);
}

/** Connects to the runner, or explains why not. Retries while it is offline. */
export async function connectRunner(): Promise<Connection> {
  stopped = false;
  attempt += 1;
  const mine = attempt;
  const set = (connection: Connection): Connection => {
    useRunner.setState({ connection });
    return connection;
  };
  try {
    const health = await fetch("/api/v1/health");
    if (!health.ok) {
      throw new Error("offline");
    }
  } catch {
    scheduleReconnect(5_000);
    return set({
      state: "offline",
      reason:
        "Runner is not reachable. Start Hilo with `pnpm start`, or the runner alone with `pnpm --filter @hilo/runner dev`.",
    });
  }
  const refused = await claimPendingCode();
  const session = readSession();
  if (session === undefined) {
    return set(
      refused === undefined ? { state: "needs-link" } : { state: "needs-link", reason: refused },
    );
  }
  const proof = await runnerProvesSession(session);
  if (proof === "ended") {
    forgetSession();
    return set({ state: "needs-link", reason: SESSION_ENDED });
  }
  if (proof === "impostor") {
    scheduleReconnect(5_000);
    return set({ state: "offline", reason: IMPOSTOR });
  }
  try {
    const session = await runnerFetch<Session>("/api/v1/session");
    setKeystore(session.keystore);
    useRunner.setState({
      killSwitch: session.killSwitch,
      mainnetKeystore: session.mainnetKeystore ?? undefined,
      mainnetNoticeSeen: session.mainnetNoticeSeen,
      mainnetLimits: session.mainnetLimits,
    });
    const connection = set({
      state: "connected",
      version: session.version,
      mainnetEnabled: session.mainnetEnabled,
    });
    await Promise.all([
      openEvents(mine),
      refreshWallets(),
      refreshChains(),
      loadConfirmations(),
      loadSchedules().catch(() => undefined),
    ]);
    connectListeners.forEach((listener) => {
      listener();
    });
    return connection;
  } catch (error) {
    if (error instanceof RunnerRequestError && error.status === 401) {
      forgetSession();
      return set({ state: "needs-link", reason: SESSION_ENDED });
    }
    scheduleReconnect(5_000);
    return set({
      state: "offline",
      reason: error instanceof Error ? error.message : "The runner did not answer.",
    });
  }
}

export function disconnectRunner(): void {
  stopped = true;
  attempt += 1;
  clearTimeout(retry);
  socket?.close();
  socket = undefined;
}

export async function refreshWallets(): Promise<void> {
  const { wallets, archived } = await runnerFetch<{
    wallets: RunnerWallet[];
    archived?: ArchivedWallet[];
  }>("/api/v1/wallets");
  useRunner.setState({ wallets, archivedWallets: archived ?? [], walletsKnown: true });
  await refreshBalances();
}

async function refreshChains(): Promise<void> {
  const { chains } = await runnerFetch<{ chains: RunnerChain[] }>("/api/v1/chains");
  useRunner.setState({ chains });
}

/** Asks the runner which local forks answer. A runner that does not say leaves them unmarked. */
export async function refreshRunningForks(): Promise<void> {
  const running = await runnerFetch<{ running: string[] }>("/api/v1/chains/running").then(
    (answer) => new Set(answer.running),
    () => undefined,
  );
  const before = useRunner.getState().runningForks;
  const same =
    running !== undefined &&
    before?.size === running.size &&
    [...running].every((key) => before.has(key));
  if (!same) {
    useRunner.setState({ runningForks: running });
  }
}

/** True when the runner was asked and this fork did not answer. */
export function isNotRunning(
  running: ReadonlySet<string> | undefined,
  fork: ChainKey | undefined,
): boolean {
  return running !== undefined && fork !== undefined && !running.has(fork);
}

/** "1.5 SOL", or nothing for an amount that does not decode. */
function balanceText(balance: Json): string[] {
  const decoded = decodeValue("amount", balance);
  if (!decoded.ok || decoded.typed.type !== "amount") {
    return [];
  }
  const { raw, decimals, token } = decoded.typed.value;
  return [`${shortAmount(formatUnits(raw, decimals))} ${token.symbol}`];
}

/** Wallet panels on screen now: balances are read only for them (`watchBalances`). */
let watchers = 0;
/** Something changed while no panel showed balances: read them when one does. */
let stale = true;
/** When balances were last read (ms): a panel opened much later reads them again. */
let readAt = 0;
const BALANCES_FRESH_MS = 30_000;
/** Balance reads under way: two can overlap when the network changes during a read. */
let reading = 0;

function balancesShown(): boolean {
  return watchers > 0 && (typeof document === "undefined" || document.visibilityState !== "hidden");
}

/**
 * A wallet panel shows balances: they are read now if out of date, and kept current while it shows.
 * Returns the function to call when it goes away.
 */
export function watchBalances(): () => void {
  watchers += 1;
  if (stale || Date.now() - readAt > BALANCES_FRESH_MS) {
    void refreshBalances();
  }
  return () => {
    watchers -= 1;
  };
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (stale && balancesShown()) {
      void refreshBalances();
    }
  });
}

/**
 * Reads the shown network's balances, if a wallet panel shows them; otherwise remembers they are out
 * of date. Every RPC read counts toward a rate limit, so nothing is read for a hidden panel.
 */
export async function refreshBalances(): Promise<void> {
  if (!balancesShown()) {
    stale = true;
    return;
  }
  stale = false;
  readAt = Date.now();
  const { balanceChain, wallets } = useRunner.getState();
  if (wallets.length === 0) {
    useRunner.setState({
      balances: new Map(),
      tokenBalances: new Map(),
      balanceError: undefined,
    });
    return;
  }
  reading += 1;
  useRunner.setState({ balancesLoading: true });
  try {
    const { balances, limitedAt } = await runnerFetch<{
      balances: Balance[];
      limitedAt?: number | null;
    }>(`/api/v1/wallets/balances?chain=${encodeURIComponent(balanceChain)}`);
    if (useRunner.getState().balanceChain !== balanceChain) {
      return; // Another network was chosen meanwhile; its own answer is on the way.
    }
    useRunner.setState({
      balances: new Map(
        balances.flatMap(({ walletId, balance }) =>
          balanceText(balance).map((text) => [walletId, text] as const),
        ),
      ),
      tokenBalances: new Map(
        balances.map(({ walletId, tokens = [] }) => [walletId, tokens.flatMap(balanceText)]),
      ),
      balanceError: undefined,
      rpcLimitedAt: limitedAt ?? undefined,
    });
  } catch (error) {
    // The last balances stay, marked out of date: the panel does not jump to "—".
    stale = true;
    useRunner.setState({
      balanceError: `Balances may be out of date: ${error instanceof Error ? error.message : String(error)}`,
    });
  } finally {
    reading -= 1;
    useRunner.setState({ balancesLoading: reading > 0 });
  }
}

let balancesSoon: ReturnType<typeof setTimeout> | undefined;

/**
 * One transaction changes state several times, and a batch sends many: they share one refresh. On a
 * Solana fork each refresh also counts toward the public RPC's rate limit.
 */
function refreshBalancesSoon(): void {
  clearTimeout(balancesSoon);
  balancesSoon = setTimeout(() => void refreshBalances(), 2_000);
}

export function setBalanceChain(key: string): void {
  if (useRunner.getState().balanceChain === key) {
    return;
  }
  // The old network's balances must not show under the new one's name while it answers.
  useRunner.setState({
    balanceChain: key,
    balances: new Map(),
    tokenBalances: new Map(),
    balanceError: undefined,
    rpcLimitedAt: undefined,
  });
  void refreshBalances();
}

const VAULT_PATHS: Readonly<Record<VaultKind, string>> = {
  development: "/api/v1/keystore",
  mainnet: "/api/v1/keystore/mainnet",
};

/** What both vaults can do. */
export interface VaultActions {
  readonly kind: VaultKind;
  /** Rebuilds a lost vault file from its words. The runner checks them against the saved wallets. */
  readonly restore: (words: readonly string[], password: string) => Promise<void>;
  /** Creates the vault and returns its words. `limits`: mainnet's, chosen with its vault. */
  readonly create: (password: string, limits?: LimitPreset) => Promise<string[]>;
  readonly unlock: (password: string) => Promise<void>;
  readonly reveal: (password: string) => Promise<string[]>;
  readonly verify: (answers: Record<string, string>) => Promise<void>;
}

interface ShownWords {
  readonly words: string[];
  readonly status: KeystoreStatus;
}

/** Vault actions. Words never enter a store: they go straight to the component that shows them. */
function vaultActions(kind: VaultKind): VaultActions {
  const post = async <T>(path: string, body: unknown): Promise<T> => {
    await proveRunner();
    return runnerFetch<T>(`${VAULT_PATHS[kind]}/${path}`, { method: "POST", body });
  };
  const shown = ({ words, status }: ShownWords): string[] => {
    setKeystore(status);
    return words;
  };
  return {
    kind,
    restore: async (words, password) => {
      setKeystore(await post<KeystoreStatus>("restore", { words, password }));
    },
    create: async (password, limits) =>
      shown(await post<ShownWords>("create", { password, limits })),
    unlock: async (password) => {
      setKeystore(await post<KeystoreStatus>("unlock", { password }));
    },
    reveal: async (password) => shown(await post<ShownWords>("reveal", { password })),
    verify: async (answers) => {
      setKeystore(await post<KeystoreStatus>("verify", { answers }));
    },
  };
}

/** Locks both vaults. */
export async function lockVaults(): Promise<void> {
  setKeystore(await runnerFetch<KeystoreStatus>("/api/v1/keystore/lock", { method: "POST" }));
}

/** The mainnet vault. The runner answers for it only while mainnet is on (ADR-0028). */
export const mainnetVault = vaultActions("mainnet");

/** The development vault, the only one that can be reset. */
export const vault = {
  ...vaultActions("development"),
  /** What a reset would remove and keep, and what blocks it. Reads no network. */
  resetPreview: (): Promise<ResetPreview> => runnerFetch<ResetPreview>("/api/v1/keystore/reset"),
  /** What every wallet holds on testnets, devnet and (read only) mainnets. */
  resetBalances: async (): Promise<readonly ResetBalance[]> =>
    (await runnerFetch<{ balances: ResetBalance[] }>("/api/v1/keystore/reset/balances")).balances,
  /** Resets the development vault. Scripts stay; the "Create vault" flow follows. */
  reset: async (password: string, confirm: string): Promise<void> => {
    await proveRunner();
    setKeystore(
      await runnerFetch<KeystoreStatus>("/api/v1/keystore/reset", {
        method: "POST",
        body: { password, confirm },
      }),
    );
  },
};

/** The actions of one vault, by kind. */
export function vaultOf(kind: VaultKind): VaultActions {
  return kind === "mainnet" ? mainnetVault : vault;
}

export async function createWallet(
  label: string,
  family: ChainFamily,
  kind: VaultKind = "development",
): Promise<void> {
  await runnerFetch("/api/v1/wallets", { method: "POST", body: { label, family, vault: kind } });
  await refreshWallets();
}

export async function renameWallet(id: string, label: string): Promise<void> {
  await runnerFetch(`/api/v1/wallets/${id}`, { method: "PATCH", body: { label } });
  await refreshWallets();
}

export async function fundOnFork(id: string, chain: string): Promise<string> {
  const { balance } = await runnerFetch<{ balance: string }>(`/api/v1/wallets/${id}/fund-on-fork`, {
    method: "POST",
    body: { chain },
  });
  await refreshBalances();
  return balance;
}
