import { JUPITER_PROGRAM_ADDRESS, type ChainClients, type SolanaClients } from "@hilo/chain";
import type { KillSwitch, RunResult } from "@hilo/engine";
import {
  addressFamily,
  AnyAddressSchema,
  decodeValue,
  DEFAULT_NETWORK,
  findChain,
  nativeToken,
  NETWORK_KEYS,
  networkOfChain,
  SolanaAddressSchema,
  TokenRefSchema,
  type ChainInfo,
  type EvmChainInfo,
  type Graph,
  type NetworkKey,
  type SolanaAddress,
  type SolanaChainInfo,
  type TokenRef,
  type VaultKind,
  vaultOfNetwork,
} from "@hilo/graph";
import { CronSchedule, nodeRegistry } from "@hilo/nodes";
import { randomUUID } from "node:crypto";
import { formatUnits, getAddress, isAddress, parseUnits, type Address } from "viem";
import { z } from "zod";
import type { HiloDatabase } from "../db/database";
import type { ScriptStore } from "../db/script-store";
import { getSetting, setSetting } from "../db/settings";
import { RequestError } from "../http/errors";
import type { Notifier } from "../notify/telegram";
import { dateText } from "../policies/policy-news";
import { ledgerNetwork } from "../tx/ledger-network";
import type { SpendingLimits } from "../tx/limits";
import type { TxRow } from "../tx/tx-store";
import type { RunManager, RunnerMode } from "../runs/run-manager";
import { evmWallets, solanaWallets, type WalletService } from "../wallets/wallet-service";
import { evmToken } from "../runs/evm-values";
import { behaviorHash } from "./graph-hash";
import {
  DEFAULT_GRANT_HOURS,
  MAX_GRANT_HOURS,
  GrantError,
  type GrantBudget,
  type Grants,
  type GrantScope,
  type GrantView,
} from "./grants";

const KEY = "schedules";
/** How far back missed runs are counted after the runner was off. */
const LOOK_BACK_MS = 8 * 24 * 3_600_000;
const RECENT_MISSES = 10;
/** An On Balance Change schedule runs at most this often per hour; more changes count as missed. */
export const MAX_BALANCE_RUNS_PER_HOUR = 6;
/** Failed runs in a row after which a schedule pauses (one message, not one per run). */
export const MAX_FAILURES_IN_A_ROW = 3;
const HOUR_MS = 3_600_000;
export const TICK_MS = 10_000;

/** What the user chose when scheduling: kept, so a schedule can be granted again in one step. */
export const GrantRequest = z.object({
  walletId: z.string().min(1),
  budgets: z
    .array(
      z.object({
        token: z.union([z.literal("native"), AnyAddressSchema]),
        perTx: z.string().regex(/^\d+(\.\d+)?$/),
        total: z.string().regex(/^\d+(\.\d+)?$/),
      }),
    )
    .min(1)
    .max(10),
  recipients: z.array(AnyAddressSchema).max(50),
  ownWallets: z.boolean(),
  swaps: z.boolean(),
  hours: z.number().positive().max(MAX_GRANT_HOURS).default(DEFAULT_GRANT_HOURS),
});
export type GrantRequest = z.infer<typeof GrantRequest>;

const Watch = z.object({
  address: z.string(),
  token: TokenRefSchema,
  pollSeconds: z.number(),
  /** The balance the trigger compares with, in base units; undefined until it is settled. */
  balance: z.string().optional(),
  /** A first read waiting for a second, equal one before it becomes `balance` (review R8). */
  candidate: z.string().optional(),
  polledAt: z.number().optional(),
});
type Watch = z.infer<typeof Watch>;

const Stored = z.object({
  id: z.string(),
  /** A Schedule trigger fires on its cron; On Balance Change when the balance it watches moves. */
  kind: z.enum(["cron", "balance"]).default("cron"),
  watch: Watch.optional(),
  scriptId: z.string(),
  scriptName: z.string(),
  triggerId: z.string(),
  cron: z.string(),
  timezone: z.string(),
  mode: z.enum(["fork", "testnet", "mainnet"]),
  /** The script's network; with the mode it names the place. Missing in schedules from before M8. */
  network: z.enum(NETWORK_KEYS).optional(),
  /** What schedules kept before M8 instead: they ran on Base or on Solana. */
  family: z.enum(["evm", "solana"]).optional(),
  request: GrantRequest,
  state: z.enum(["active", "paused"]),
  pausedReason: z.string().optional(),
  grantId: z.string().optional(),
  createdAt: z.number(),
  checkedAt: z.number(),
  lastRun: z
    .object({
      runId: z.string(),
      at: z.number(),
      status: z.string(),
      message: z.string().optional(),
    })
    .optional(),
  missed: z.object({ count: z.number(), recent: z.array(z.number()) }),
  /** When it last started runs (balance schedules, for the hourly cap). */
  fired: z.array(z.number()).default([]),
  /** Failed runs in a row. */
  failures: z.number().default(0),
  /** The grant whose last run before its expiry was announced. */
  lastRunTold: z.string().optional(),
});
type StoredSchedule = z.infer<typeof Stored>;

export interface ScheduleView extends StoredSchedule {
  /** The next times it fires (ms), whether active or not. */
  readonly next: readonly number[];
  readonly grant: GrantView | undefined;
  readonly network: NetworkKey;
  /** Paused, and its grant still covers the script: the password is enough to go on. */
  readonly resumable: boolean;
}

/** A saved script's trigger, read from its graph. */
interface FoundTrigger {
  readonly graph: Graph;
  readonly cron: string;
  readonly timezone: string;
  readonly mode: RunnerMode;
  readonly network: NetworkKey;
  readonly kind: "cron" | "balance";
  readonly watch: Watch | undefined;
}

/** The addresses as their family writes them, or a refusal that names the odd one out. */
function evmAddress(text: string, network: string): Address {
  if (!isAddress(text)) {
    throw new RequestError(400, `${text} is not an address of ${network}.`);
  }
  return getAddress(text);
}

function solanaAddressOf(text: string, network: string): SolanaAddress {
  const parsed = SolanaAddressSchema.safeParse(text);
  if (!parsed.success) {
    throw new RequestError(400, `${text} is not an address of ${network}.`);
  }
  return parsed.data;
}

/**
 * Runs scripts on their Schedule triggers (M6), each with its grant (ADR-0019). Without a live
 * grant, with the kill switch on, or after the script changed, a schedule pauses, and every time
 * it should have run counts as missed. The runner's restart pauses all of them, since the keys of
 * their grants were only in memory; resuming goes on with the same grants.
 */
export class Scheduler {
  #schedules: StoredSchedule[];
  #timer: ReturnType<typeof setInterval> | undefined;
  /** Set when the runner shuts down: from then on nothing changes (the restart pauses them). */
  #stopped = false;

  constructor(
    private readonly o: {
      readonly db: HiloDatabase;
      readonly scripts: ScriptStore;
      readonly wallets: WalletService;
      readonly chains: ChainClients;
      readonly solana: SolanaClients;
      readonly runs: RunManager;
      readonly grants: Grants;
      readonly killSwitch: KillSwitch;
      readonly notifier: Notifier;
      readonly limits: SpendingLimits;
      /** The transactions of a run, for the message about a mainnet one. */
      readonly transactions: (runId: string) => readonly TxRow[];
      /** Says something in the console and on Telegram. */
      readonly announce: (message: string) => void;
      /** The list changed (the editors reload it). */
      readonly publish: () => void;
      readonly now?: () => number;
    },
  ) {
    this.#schedules = this.#load();
    // The keys of the grants do not survive a restart, so no schedule is active after one.
    for (const schedule of this.#schedules) {
      if (schedule.state === "active") {
        // One message tells about all of them (`PolicyNews`).
        this.#pause(schedule, "The runner restarted.", { tell: false });
      }
    }
    // A grant whose schedule was never saved (a crash in between) has nobody to use it.
    for (const { id } of o.grants.list()) {
      if (!this.#schedules.some(({ grantId }) => grantId === id)) {
        o.grants.end(id, "Its schedule no longer exists.");
      }
    }
    o.grants.onStop((grant, reason, how) => {
      if (this.#stopped) {
        return;
      }
      for (const schedule of this.#schedules) {
        if (schedule.grantId !== grant.id) {
          continue;
        }
        if (how === "ended") {
          delete schedule.grantId;
        }
        if (schedule.state === "active") {
          this.#pause(schedule, reason);
        }
      }
      this.#save();
    });
    this.#save();
  }

  #now(): number {
    return (this.o.now ?? Date.now)();
  }

  #load(): StoredSchedule[] {
    const text = getSetting(this.o.db, KEY);
    if (text === undefined) {
      return [];
    }
    const parsed = z.array(Stored).safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : [];
  }

  #save(): void {
    setSetting(this.o.db, KEY, JSON.stringify(this.#schedules));
    this.o.publish();
  }

  start(): void {
    this.#timer ??= setInterval(() => {
      this.tick();
    }, TICK_MS);
    this.#timer.unref();
  }

  /** For shutdown: stops looking, and stops recording anything. */
  stop(): void {
    this.#stopped = true;
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  list(): ScheduleView[] {
    const now = this.#now();
    return this.#schedules.map((schedule) => {
      const grant =
        schedule.grantId === undefined
          ? undefined
          : this.o.grants.list().find((view) => view.id === schedule.grantId);
      let next: number[] = [];
      try {
        next =
          schedule.kind === "cron"
            ? new CronSchedule(schedule.cron, schedule.timezone).next(now, 3, 31)
            : [];
      } catch {
        // Shown as no upcoming runs.
      }
      const network = schedule.network ?? DEFAULT_NETWORK[schedule.family ?? "evm"];
      const resumable =
        schedule.state === "paused" &&
        grant !== undefined &&
        this.#hashOf(schedule.scriptId) === grant.graphHash;
      return { ...schedule, network, next, grant, resumable };
    });
  }

  /** Schedules a saved script's Schedule trigger, with a new grant (needs the vault password). */
  async create(
    scriptId: string,
    triggerId: string,
    request: GrantRequest,
    password: string,
    shownHash: string,
  ): Promise<ScheduleView> {
    this.#refuseWhileKilled();
    const found = this.#trigger(scriptId, triggerId);
    this.#sameAsShown(found.graph, shownHash);
    const duplicate = (): boolean =>
      this.#schedules.some((s) => s.scriptId === scriptId && s.triggerId === triggerId);
    if (duplicate()) {
      throw new RequestError(409, "This trigger is already scheduled. Renew it instead.");
    }
    return this.#exclusive(`trigger:${scriptId}:${triggerId}`, async () => {
      const schedule = await this.#newSchedule(
        { ...found, scriptId, triggerId },
        request,
        password,
      );
      // Checked again: another request may have scheduled it while the password was checked.
      if (duplicate()) {
        if (schedule.grantId !== undefined) {
          this.o.grants.end(schedule.grantId, "This trigger was scheduled twice.");
        }
        throw new RequestError(409, "This trigger is already scheduled. Renew it instead.");
      }
      this.#schedules.push(schedule);
      this.#save();
      return this.#view(schedule.id);
    });
  }

  async #newSchedule(
    found: FoundTrigger & { readonly scriptId: string; readonly triggerId: string },
    request: GrantRequest,
    password: string,
  ): Promise<StoredSchedule> {
    const { scriptId, triggerId, graph, cron, timezone, mode, network, kind, watch } = found;
    const now = this.#now();
    const schedule: StoredSchedule = {
      id: randomUUID(),
      scriptId,
      scriptName: graph.name,
      triggerId,
      kind,
      ...(watch === undefined ? {} : { watch }),
      cron,
      timezone,
      mode,
      network,
      request,
      state: "paused",
      createdAt: now,
      checkedAt: now,
      missed: { count: 0, recent: [] },
      fired: [],
      failures: 0,
    };
    await this.#grant(schedule, graph, password);
    return schedule;
  }

  /** One grant at a time per key: concurrent requests would leave a grant behind (review R4). */
  readonly #busy = new Set<string>();

  async #exclusive<T>(key: string, work: () => Promise<T>): Promise<T> {
    if (this.#busy.has(key)) {
      throw new RequestError(409, "This schedule is already being granted. Wait a moment.");
    }
    this.#busy.add(key);
    try {
      return await work();
    } finally {
      this.#busy.delete(key);
    }
  }

  #refuseWhileKilled(): void {
    if (this.o.killSwitch.tripped) {
      throw new RequestError(409, "The kill switch is on. Reset it before granting a schedule.");
    }
  }

  /**
   * The password approves the script the user saw, not whatever is saved when it arrives
   * (review R1): the editor sends the hash of what it shows.
   */
  #sameAsShown(graph: Graph, shownHash: string): void {
    if (behaviorHash(graph) !== shownHash) {
      throw new RequestError(
        409,
        "The script saved in the runner is not the one you see. Open it, check it, and try again.",
      );
    }
  }

  #hashOf(scriptId: string): string | undefined {
    const graph = this.o.scripts.get(scriptId);
    return graph === undefined ? undefined : behaviorHash(graph);
  }

  /** The grants of paused schedules, for `resumePolicies`. Refuses one that needs a new grant. */
  grantsToResume(ids: readonly string[]): string[] {
    // What was due while they were paused is counted as missed now, not run late.
    this.tick();
    const all = this.list();
    return ids.map((id) => {
      const found = all.find((schedule) => schedule.id === id);
      if (found === undefined) {
        throw new RequestError(404, "One of these schedules does not exist any more.");
      }
      if (!found.resumable || found.grantId === undefined) {
        throw new RequestError(
          409,
          `"${found.scriptName}" cannot be resumed as it was. Open the script, check it, and renew its schedule.`,
        );
      }
      return found.grantId;
    });
  }

  /** Their grants sign again: the schedules go on. */
  resumed(grantIds: readonly string[]): void {
    for (const schedule of this.#schedules) {
      if (schedule.grantId !== undefined && grantIds.includes(schedule.grantId)) {
        schedule.state = "active";
        delete schedule.pausedReason;
        // A balance that moved while it was paused is not acted on.
        delete schedule.watch?.balance;
        delete schedule.watch?.candidate;
      }
    }
    this.#save();
  }

  /**
   * Gives a schedule a new grant, for the script as the user sees it (`shownHash`), which must
   * be the one saved in the runner.
   */
  async renew(
    id: string,
    password: string,
    shownHash: string,
    request?: GrantRequest,
  ): Promise<ScheduleView> {
    return this.#exclusive(`schedule:${id}`, () => this.#renew(id, password, shownHash, request));
  }

  async #renew(
    id: string,
    password: string,
    shownHash: string,
    request?: GrantRequest,
  ): Promise<ScheduleView> {
    const schedule = this.#find(id);
    this.#refuseWhileKilled();
    const { graph, cron, timezone, mode, network, watch } = this.#trigger(
      schedule.scriptId,
      schedule.triggerId,
    );
    this.#sameAsShown(graph, shownHash);
    if (watch !== undefined) {
      // Watch what the script says now, from a fresh look (a change while paused is not acted on).
      schedule.watch = watch;
    }
    if (schedule.grantId !== undefined) {
      this.o.grants.end(schedule.grantId, "Replaced by a new grant.");
    }
    Object.assign(schedule, {
      cron,
      timezone,
      // The script may name another network now; the new grant is for that one.
      mode,
      network,
      scriptName: graph.name,
      request: request ?? schedule.request,
      failures: 0,
    });
    await this.#grant(schedule, graph, password);
    this.#save();
    return this.#view(id);
  }

  pause(id: string): ScheduleView {
    const schedule = this.#find(id);
    this.o.grants.interrupt(id);
    this.#pause(schedule, "Paused in the editor.", { tell: false });
    this.#save();
    return this.#view(id);
  }

  remove(id: string): void {
    const schedule = this.#find(id);
    this.o.grants.interrupt(id);
    if (schedule.grantId !== undefined) {
      this.o.grants.end(schedule.grantId, "The schedule was deleted.");
    }
    this.#schedules = this.#schedules.filter((s) => s.id !== id);
    this.#save();
  }

  /** How many schedules sign with a vault. */
  count(vault: VaultKind): number {
    return this.#schedules.filter(({ mode }) => vaultOfNetwork(mode) === vault).length;
  }

  /** Deletes every schedule of a vault and ends its grant: for the development vault reset. */
  removeAll(reason: string, vault: VaultKind): void {
    const [gone, kept] = [true, false].map((of) =>
      this.#schedules.filter(({ mode }) => (vaultOfNetwork(mode) === vault) === of),
    ) as [StoredSchedule[], StoredSchedule[]];
    this.#schedules = kept;
    for (const { id, grantId } of gone) {
      this.o.grants.interrupt(id);
      if (grantId !== undefined) {
        this.o.grants.end(grantId, reason);
      }
    }
    this.#save();
  }

  /** Starts what is due, and counts what cannot run as missed. Called every few seconds. */
  tick(): void {
    if (this.#stopped) {
      return;
    }
    const now = this.#now();
    // Ends expired grants (and so pauses their schedules) even when nothing is due.
    this.o.grants.list();
    let changed = false;
    for (const schedule of this.#schedules) {
      if (schedule.kind === "balance") {
        this.#watchBalance(schedule, now);
        continue;
      }
      const from = Math.max(schedule.checkedAt, now - LOOK_BACK_MS);
      let due: number[];
      try {
        due = new CronSchedule(schedule.cron, schedule.timezone).between(from, now, 20_000);
      } catch {
        due = [];
      }
      schedule.checkedAt = now;
      if (due.length === 0) {
        continue;
      }
      changed = true;
      this.#fire(schedule, due, now);
    }
    if (changed) {
      this.#save();
    }
  }

  /** Runs once for the last of `due`, or counts them all as missed when it cannot. */
  #fire(schedule: StoredSchedule, due: readonly number[], now: number): void {
    const blocked = this.#blocked(schedule);
    if (blocked !== undefined) {
      if (schedule.state === "active") {
        this.#pause(schedule, blocked);
      }
      this.#miss(schedule, due);
      return;
    }
    const running = schedule.lastRun !== undefined && this.o.runs.isActive(schedule.lastRun.runId);
    if (running) {
      this.#miss(schedule, due);
      return;
    }
    // After a pause in the runner's process (sleep), run once, not once per missed minute.
    this.#miss(schedule, due.slice(0, -1));
    schedule.fired = [...schedule.fired.filter((at) => now - at < HOUR_MS), now];
    this.#run(schedule, due.at(-1) ?? now);
  }

  readonly #polling = new Set<string>();

  /** Looks at the watched balance every `pollSeconds`; a change fires the trigger. */
  #watchBalance(schedule: StoredSchedule, now: number): void {
    const { watch } = schedule;
    if (
      watch === undefined ||
      this.#polling.has(schedule.id) ||
      now - (watch.polledAt ?? 0) < watch.pollSeconds * 1000
    ) {
      return;
    }
    this.#polling.add(schedule.id);
    watch.polledAt = now;
    void this.poll(schedule.id).finally(() => {
      this.#polling.delete(schedule.id);
    });
  }

  /**
   * One look at a watched balance. The first look only remembers it; a later different one fires
   * the trigger (or counts as missed when the schedule cannot run). Public for tests.
   */
  async poll(id: string): Promise<void> {
    const schedule = this.#schedules.find((candidate) => candidate.id === id);
    const watch = schedule?.watch;
    if (schedule === undefined || watch === undefined) {
      return;
    }
    let balance: string;
    try {
      const { address, token } = watch;
      const amount =
        token.family === "solana"
          ? await this.o.solana.balanceOf(address as SolanaAddress, token)
          : await this.o.chains.balanceOf(getAddress(address), evmToken(token));
      balance = amount.raw.toString();
    } catch {
      // The network is unreachable: look again next time.
      return;
    }
    if (this.#stopped) {
      return;
    }
    const before = watch.balance;
    if (before === undefined) {
      // A baseline needs two equal reads: public RPCs balance requests over nodes that lag each
      // other, and one stale read after the script's own run would fire it again (review R8).
      if (watch.candidate === balance) {
        watch.balance = balance;
        delete watch.candidate;
      } else {
        watch.candidate = balance;
      }
    } else if (before !== balance) {
      watch.balance = balance;
      const now = this.#now();
      schedule.fired = schedule.fired.filter((at) => now - at < HOUR_MS);
      if (schedule.fired.length >= MAX_BALANCE_RUNS_PER_HOUR) {
        // Anyone can send to a wallet: a stream of tiny deposits must not start a stream of runs.
        this.#miss(schedule, [now]);
      } else {
        this.#fire(schedule, [now], now);
      }
    }
    this.#save();
  }

  /** Why an active schedule cannot run now, or undefined. Ends a grant the script outgrew. */
  #blocked(schedule: StoredSchedule): string | undefined {
    if (schedule.state === "paused") {
      return schedule.pausedReason ?? "Paused.";
    }
    if (this.o.killSwitch.tripped) {
      return `The kill switch is on: ${this.o.killSwitch.reason ?? "pressed"}.`;
    }
    const grant = schedule.grantId === undefined ? undefined : this.o.grants.get(schedule.grantId);
    if (grant === undefined) {
      return "The grant ended. Renew the schedule to go on.";
    }
    const graph = this.o.scripts.get(schedule.scriptId);
    if (graph === undefined) {
      const reason = "The script was deleted from the runner.";
      this.o.grants.end(grant.id, reason);
      return reason;
    }
    if (behaviorHash(graph) !== grant.graphHash) {
      const reason =
        "The script changed since it was granted, so the grant no longer covers it. Renew it to approve this version.";
      this.o.grants.end(grant.id, reason);
      return reason;
    }
    return undefined;
  }

  #run(schedule: StoredSchedule, at: number): void {
    const graph = this.o.scripts.get(schedule.scriptId);
    const grantId = schedule.grantId;
    if (graph === undefined || grantId === undefined) {
      return;
    }
    try {
      const runId = this.o.runs.start(graph, schedule.triggerId, schedule.mode, undefined, {
        grantId,
        onFinished: (result) => {
          this.#finished(schedule.id, runId, result);
        },
      });
      schedule.lastRun = { runId, at, status: "running" };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      schedule.lastRun = { runId: "", at, status: "failed", message };
      this.#tell(`Hilo: the scheduled run of "${schedule.scriptName}" could not start: ${message}`);
    }
  }

  #finished(id: string, runId: string, result: RunResult): void {
    if (this.#stopped) {
      return;
    }
    const schedule = this.#schedules.find((s) => s.id === id);
    if (schedule?.lastRun?.runId !== runId) {
      return;
    }
    const message = result.error?.message;
    schedule.lastRun = {
      ...schedule.lastRun,
      status: result.status,
      ...(message === undefined ? {} : { message }),
    };
    if (schedule.watch !== undefined) {
      // The run usually moved this very balance (a sweep): settle a new baseline without firing,
      // so a script never triggers itself in a loop.
      delete schedule.watch.balance;
      delete schedule.watch.candidate;
      schedule.watch.polledAt = 0;
    }
    if (result.status === "failed") {
      schedule.failures += 1;
      if (schedule.failures >= MAX_FAILURES_IN_A_ROW && schedule.state === "active") {
        this.#pause(
          schedule,
          `Its last ${String(schedule.failures)} runs failed (the last: ${message ?? "see Run History"}). Fix the script, then renew it.`,
          { end: true },
        );
      } else if (schedule.failures === 1) {
        // One message when it starts failing, not one per run (review R9).
        this.#tell(
          `Hilo: the scheduled run of "${schedule.scriptName}" failed: ${message ?? "see Run History"}`,
        );
      }
    } else if (result.status === "succeeded") {
      schedule.failures = 0;
    }
    if (schedule.mode === "mainnet") {
      this.#tellSent(schedule, runId);
    }
    this.#tellLastRun(schedule);
    this.#save();
  }

  /** What a scheduled run sent on mainnet, since nobody was there to see it. */
  #tellSent(schedule: StoredSchedule, runId: string): void {
    const sent = this.o.transactions(runId);
    if (sent.length > 0) {
      const lines = sent.map(
        ({ chainKey, summary, state }) =>
          `${networkOfChain(chainKey)?.name ?? chainKey} · MAINNET · ${summary.title}: ${state}`,
      );
      this.#tell([`Hilo: "${schedule.scriptName}" ran on schedule.`, ...lines].join("\n"));
    }
  }

  /** Once per grant: that the run that just ended was the last it covers. */
  #tellLastRun(schedule: StoredSchedule): void {
    const { grantId } = schedule;
    const grant = grantId === undefined ? undefined : this.o.grants.get(grantId);
    if (grant === undefined || schedule.kind !== "cron" || schedule.lastRunTold === grantId) {
      return;
    }
    const [next] = new CronSchedule(schedule.cron, schedule.timezone).next(this.#now(), 1, 400);
    if (next === undefined || next < grant.expiresAt) {
      return;
    }
    schedule.lastRunTold = grantId;
    this.o.announce(
      `"${schedule.scriptName}" ran for the last time under this grant. It expires on ${dateText(grant.expiresAt)}, before the next run on ${dateText(next)}. Renew it to go on.`,
    );
  }

  #miss(schedule: StoredSchedule, times: readonly number[]): void {
    if (times.length === 0) {
      return;
    }
    schedule.missed = {
      count: schedule.missed.count + times.length,
      recent: [...schedule.missed.recent, ...times].slice(-RECENT_MISSES),
    };
  }

  /** Whatever paused it, the key goes (review R2). `end`: only a new grant may start it again. */
  #pause(schedule: StoredSchedule, reason: string, { tell = true, end = false } = {}): void {
    const { grantId } = schedule;
    // Paused first, so the listener above does not pause it twice.
    schedule.state = "paused";
    schedule.pausedReason = reason;
    if (grantId !== undefined && end) {
      this.o.grants.end(grantId, reason);
    } else if (grantId !== undefined) {
      this.o.grants.pause(grantId, reason);
    }
    if (tell) {
      this.#tell(`Hilo: the schedule of "${schedule.scriptName}" is paused. ${reason}`);
    }
  }

  #tell(message: string): void {
    if (this.o.notifier.configured) {
      void this.o.notifier.send(message).catch(() => undefined);
    }
  }

  async #grant(schedule: StoredSchedule, graph: Graph, password: string): Promise<void> {
    const chain = findChain(graph.settings.chainDefault);
    if (chain === undefined) {
      throw new RequestError(400, "The script's network is unknown.");
    }
    const { request } = schedule;
    // From before its tokens are read: a pause or a deletion meanwhile wins.
    const interrupted = this.o.grants.watch(vaultOfNetwork(schedule.mode), schedule.id);
    const scope =
      chain.family === "evm"
        ? await this.#evmScope(schedule, graph, chain)
        : await this.#solanaScope(schedule, graph, chain);
    if (chain.network === "mainnet") {
      this.#withinLimits(chain, scope);
    }
    let grant;
    try {
      grant = await this.o.grants.create(scope, request.hours, password, interrupted);
    } catch (error) {
      // Perhaps it was pressed while the password was being checked: say so.
      this.#refuseWhileKilled();
      throw error instanceof GrantError ? new RequestError(400, error.message) : error;
    }
    schedule.grantId = grant.id;
    schedule.state = "active";
    delete schedule.pausedReason;
  }

  /** A budget above the network's limit would only fail at its first run: refused now, by name. */
  #withinLimits(chain: ChainInfo, { budgets }: GrantScope): void {
    for (const { token, symbol, decimals, perTx } of budgets) {
      const most = this.o.limits.perTx(ledgerNetwork(chain), token);
      if (most === undefined) {
        throw new RequestError(
          400,
          `${symbol} has no spending limit on ${chain.name}. Set one in Limits first.`,
        );
      }
      if (most !== "none" && perTx > most) {
        throw new RequestError(
          400,
          `${formatUnits(perTx, decimals)} ${symbol} per transaction is above your limit on ${chain.name}, ${formatUnits(most, decimals)} ${symbol}. Choose less, or raise the limit.`,
        );
      }
    }
  }

  #walletId({ request, mode }: StoredSchedule): string {
    const wallet = this.o.wallets
      .inVault(vaultOfNetwork(mode))
      .find(({ id }) => id === request.walletId);
    if (wallet === undefined) {
      throw new RequestError(
        400,
        `Choose one of your ${mode === "mainnet" ? "mainnet" : "test"} wallets for the schedule.`,
      );
    }
    return wallet.id;
  }

  async #evmScope(
    schedule: StoredSchedule,
    graph: Graph,
    chain: EvmChainInfo,
  ): Promise<GrantScope> {
    const { request } = schedule;
    const wallet = this.o.wallets.getEvm(this.#walletId(schedule));
    const budgets: GrantBudget[] = [];
    for (const budget of request.budgets) {
      const token =
        budget.token === "native"
          ? { symbol: chain.nativeSymbol, decimals: chain.nativeDecimals }
          : await this.o.chains.tokenInfo(chain.key, evmAddress(budget.token, chain.name));
      budgets.push({
        token: budget.token === "native" ? "native" : budget.token.toLowerCase(),
        symbol: token.symbol,
        decimals: token.decimals,
        perTx: parseUnits(budget.perTx, token.decimals),
        total: parseUnits(budget.total, token.decimals),
      });
    }
    const recipients: Address[] = [
      ...request.recipients.map((address) => evmAddress(address, chain.name)),
      ...(request.ownWallets
        ? evmWallets(this.o.wallets.inVault(vaultOfNetwork(chain.network))).map(
            (own) => own.address,
          )
        : []),
    ];
    const router = request.swaps ? (await this.o.chains.dex(chain.key)).router : undefined;
    return {
      family: "evm",
      scriptId: schedule.scriptId,
      graphHash: behaviorHash(graph),
      walletId: wallet.id,
      walletIndex: wallet.index,
      address: wallet.address,
      chainKey: chain.key,
      budgets,
      recipients,
      router,
    };
  }

  /** Budgets per mint, base58 recipients, and swaps through Jupiter (ADR-0022 §7). */
  async #solanaScope(
    schedule: StoredSchedule,
    graph: Graph,
    chain: SolanaChainInfo,
  ): Promise<GrantScope> {
    const { request } = schedule;
    const wallet = this.o.wallets.getSolana(this.#walletId(schedule));
    const budgets: GrantBudget[] = [];
    for (const budget of request.budgets) {
      const token =
        budget.token === "native" ? "native" : solanaAddressOf(budget.token, chain.name);
      const { symbol, decimals } = (await this.o.solana.describeToken(chain.key, token)).token;
      budgets.push({
        token,
        symbol,
        decimals,
        perTx: parseUnits(budget.perTx, decimals),
        total: parseUnits(budget.total, decimals),
      });
    }
    if (request.swaps) {
      if (!this.o.solana.config(chain.key).swaps) {
        throw new RequestError(
          400,
          `Swaps are not available on ${chain.name}: Jupiter only works with mainnet's pools. Schedule it on the local Solana fork.`,
        );
      }
      await this.o.solana.requireProgram(chain.key, "Jupiter", JUPITER_PROGRAM_ADDRESS);
    }
    return {
      family: "solana",
      scriptId: schedule.scriptId,
      graphHash: behaviorHash(graph),
      walletId: wallet.id,
      walletIndex: wallet.index,
      address: wallet.address,
      chainKey: chain.key,
      budgets,
      recipients: [
        ...request.recipients.map((address) => solanaAddressOf(address, chain.name)),
        ...(request.ownWallets
          ? solanaWallets(this.o.wallets.inVault(vaultOfNetwork(chain.network))).map(
              (own) => own.address,
            )
          : []),
      ],
      swaps: request.swaps,
    };
  }

  /** The saved script and its Schedule trigger, checked. */
  #trigger(scriptId: string, triggerId: string): FoundTrigger {
    const graph = this.o.scripts.get(scriptId);
    if (graph === undefined) {
      throw new RequestError(404, "Save the script to the runner first, then schedule it.");
    }
    const node = graph.nodes.find((candidate) => candidate.id === triggerId);
    const chain = findChain(graph.settings.chainDefault);
    const version = chain?.network;
    const network = networkOfChain(graph.settings.chainDefault)?.key;
    if (chain === undefined || network === undefined || version === undefined) {
      throw new RequestError(400, "The script's network is unknown.");
    }
    if (version === "mainnet") {
      const family = chain.family === "evm" ? this.o.chains : this.o.solana;
      const problem = family.writeProblem(chain.key);
      if (problem !== undefined) {
        throw new RequestError(400, problem);
      }
    }
    const mode = version;
    if (node?.type === "trigger.onBalanceChange") {
      const watch = this.#watchOf(graph, node);
      return { graph, cron: "", timezone: "UTC", mode, network, kind: "balance", watch };
    }
    if (node?.type !== "trigger.schedule") {
      throw new RequestError(
        400,
        "Pick a Schedule or On Balance Change block of the script to schedule.",
      );
    }
    const config = nodeRegistry.get("trigger.schedule")?.config.safeParse(node.config);
    const parsed = z.object({ cron: z.string(), timezone: z.string() }).safeParse(config?.data);
    if (config?.success !== true || !parsed.success) {
      throw new RequestError(400, "The Schedule block's settings are not valid. Fix them first.");
    }
    try {
      new CronSchedule(parsed.data.cron, parsed.data.timezone);
    } catch (error) {
      throw new RequestError(400, error instanceof Error ? error.message : String(error));
    }
    return { graph, ...parsed.data, mode, network, kind: "cron", watch: undefined };
  }

  /** What an On Balance Change block watches: its wallet and token literals, and how often. */
  #watchOf(graph: Graph, node: Graph["nodes"][number]): Watch {
    const wallet = decodeValue("wallet", node.literals.wallet);
    if (!wallet.ok || wallet.typed.type !== "wallet") {
      throw new RequestError(400, "Choose the wallet the On Balance Change block watches.");
    }
    let token: TokenRef = nativeToken(graph.settings.chainDefault);
    if (node.literals.token !== undefined) {
      const decoded = decodeValue("token", node.literals.token);
      if (!decoded.ok || decoded.typed.type !== "token") {
        throw new RequestError(400, "The On Balance Change block's token is not valid.");
      }
      token = decoded.typed.value;
    }
    if (addressFamily(wallet.typed.value.address) !== token.family) {
      throw new RequestError(
        400,
        "The On Balance Change block's wallet and token are of different networks. Pick both on the same one.",
      );
    }
    const config = nodeRegistry.get("trigger.onBalanceChange")?.config.safeParse(node.config);
    const poll = z.object({ pollSeconds: z.number() }).safeParse(config?.data);
    return {
      address: wallet.typed.value.address,
      token,
      pollSeconds: poll.success ? poll.data.pollSeconds : 60,
    };
  }

  #find(id: string): StoredSchedule {
    const schedule = this.#schedules.find((s) => s.id === id);
    if (schedule === undefined) {
      throw new RequestError(404, "There is no such schedule.");
    }
    return schedule;
  }

  #view(id: string): ScheduleView {
    const view = this.list().find((schedule) => schedule.id === id);
    if (view === undefined) {
      throw new RequestError(404, "There is no such schedule.");
    }
    return view;
  }
}
