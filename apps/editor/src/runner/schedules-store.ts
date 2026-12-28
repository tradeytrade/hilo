import type { Graph, NetworkKey } from "@hilo/graph";
import { create } from "zustand";
import { runnerFetch } from "./client";

export interface GrantRequest {
  readonly walletId: string;
  readonly budgets: readonly {
    readonly token: string;
    readonly perTx: string;
    readonly total: string;
  }[];
  readonly recipients: readonly string[];
  readonly ownWallets: boolean;
  readonly swaps: boolean;
  readonly hours: number;
}

export interface GrantView {
  readonly id: string;
  readonly address: string;
  readonly chainKey: string;
  readonly expiresAt: number;
  readonly budgets: readonly {
    readonly token: string;
    readonly symbol: string;
    readonly decimals: number;
    /** Base units, as decimal strings. */
    readonly perTx: string;
    readonly total: string;
    readonly spent: string;
  }[];
}

/** A schedule as the runner reports it (`GET /api/v1/schedules`). */
export interface ScheduleView {
  readonly id: string;
  readonly kind: "cron" | "balance";
  readonly scriptId: string;
  readonly scriptName: string;
  readonly triggerId: string;
  readonly cron: string;
  readonly timezone: string;
  readonly mode: "fork" | "testnet";
  readonly network: NetworkKey;
  readonly watch?: {
    readonly address: string;
    readonly token: { readonly symbol: string };
    readonly pollSeconds: number;
  };
  readonly request: GrantRequest;
  readonly state: "active" | "paused";
  readonly pausedReason?: string;
  readonly createdAt: number;
  readonly lastRun?: {
    readonly runId: string;
    readonly at: number;
    readonly status: string;
    readonly message?: string;
  };
  readonly missed: { readonly count: number; readonly recent: readonly number[] };
  readonly next: readonly number[];
  readonly grant: GrantView | undefined;
  /** Paused, and the password is enough to go on with the grant it has. */
  readonly resumable: boolean;
}

interface SchedulesState {
  readonly schedules: readonly ScheduleView[];
  /** Whether Telegram is set up in the runner's .env; undefined until asked. */
  readonly telegram: boolean | undefined;
}

export const useSchedules = create<SchedulesState>(() => ({
  schedules: [],
  telegram: undefined,
}));

/** Reloads the schedules (the runner says when they change). */
export async function loadSchedules(): Promise<void> {
  const [{ schedules }, { telegram }] = await Promise.all([
    runnerFetch<{ schedules: ScheduleView[] }>("/api/v1/schedules"),
    runnerFetch<{ telegram: boolean }>("/api/v1/notify"),
  ]);
  useSchedules.setState({ schedules, telegram });
}

export async function createSchedule(
  scriptId: string,
  triggerId: string,
  grant: GrantRequest,
  password: string,
  /** The script as the editor shows it: the password approves that version, and only that. */
  graph: Graph,
): Promise<void> {
  await runnerFetch("/api/v1/schedules", {
    method: "POST",
    body: { scriptId, triggerId, grant, password, graph },
  });
  await loadSchedules();
}

/** Goes on with paused schedules: same expiry, and what is left of their budgets. */
export async function resumeSchedules(ids: readonly string[], password: string): Promise<void> {
  await runnerFetch("/api/v1/auto-signing/resume", {
    method: "POST",
    body: { vault: "development", schedules: ids, password },
  });
  await loadSchedules();
}

/** A new grant, expiry and budget, for `graph`: the script as the editor shows it. */
export async function renewSchedule(id: string, password: string, graph: Graph): Promise<void> {
  await runnerFetch(`/api/v1/schedules/${encodeURIComponent(id)}/renew`, {
    method: "POST",
    body: { password, graph },
  });
  await loadSchedules();
}

export async function pauseSchedule(id: string): Promise<void> {
  await runnerFetch(`/api/v1/schedules/${encodeURIComponent(id)}/pause`, { method: "POST" });
  await loadSchedules();
}

export async function deleteSchedule(id: string): Promise<void> {
  await runnerFetch(`/api/v1/schedules/${encodeURIComponent(id)}`, { method: "DELETE" });
  await loadSchedules();
}

export async function sendTestNotification(): Promise<void> {
  await runnerFetch("/api/v1/notify/test", { method: "POST" });
}

/** The schedule a run came from, if it came from one (matched by script and trigger). */
export function scheduleOf(scriptId: string, triggerId: string): ScheduleView | undefined {
  return useSchedules
    .getState()
    .schedules.find(
      (schedule) => schedule.scriptId === scriptId && schedule.triggerId === triggerId,
    );
}
