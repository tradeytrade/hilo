import type { VaultKind } from "@hilo/graph";
import { create } from "zustand";
import { runnerFetch } from "./client";
import { loadSchedules } from "./schedules-store";

export const RULE_ACTIONS = [
  "transfer",
  "swap",
  "approve",
  "batch-sell",
  "create-token",
  "bundle",
  "close-accounts",
] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];

/** Amounts are base units, as decimal strings. */
export interface CapView {
  readonly chain: string;
  readonly token: string;
  readonly symbol: string;
  readonly decimals: number;
  readonly perTx?: string;
  readonly perDay?: string;
  readonly total?: string;
  /** It may be bought, but never leaves the wallet. */
  readonly buyOnly?: true;
  readonly spentToday: string;
  readonly spentTotal: string;
}

export interface Recipients {
  readonly any: boolean;
  readonly ownWallets: boolean;
  readonly addresses: readonly string[];
}

/** A rule as the runner reports it (`GET /api/v1/auto-signing`). */
export interface RuleView {
  readonly id: string;
  readonly name: string;
  readonly vault: VaultKind;
  /** The preset "Auto-approve everything". */
  readonly everything?: true;
  readonly networks: "all" | readonly string[];
  readonly wallets: "any" | readonly string[];
  readonly actions: "any" | readonly RuleAction[];
  readonly anyToken: boolean;
  readonly caps: readonly CapView[];
  readonly recipients: Recipients;
  readonly scripts:
    "any" | readonly { readonly id: string; readonly name: string; readonly hash?: string }[];
  /** Names of the pinned scripts that are not the pinned version any more. */
  readonly changedScripts: readonly string[];
  readonly overrideLimits: boolean;
  readonly state: "active" | "paused" | "expired";
  readonly reason?: string;
  readonly startedAt: number;
  readonly expiresAt: number;
  readonly maxHours: number;
  readonly signedToday: number;
  /** Millionths of a dollar. */
  readonly capMicroUsd?: string;
  readonly microUsdToday: string;
}

/** A rule to save. Amounts as typed, in whole tokens; an empty one is no limit. */
export interface RuleInput {
  readonly name: string;
  readonly vault: VaultKind;
  readonly networks: "all" | readonly string[];
  readonly wallets: "any" | readonly string[];
  readonly actions: "any" | readonly RuleAction[];
  readonly anyToken: boolean;
  readonly caps: readonly {
    readonly chain: string;
    readonly token: string;
    readonly perTx: string;
    readonly perDay: string;
    readonly total: string;
    readonly buyOnly?: boolean;
  }[];
  readonly recipients: Recipients;
  readonly scripts: "any" | readonly { readonly id: string; readonly pinned: boolean }[];
  readonly overrideLimits: boolean;
  readonly hours: number;
}

export const useAutoSigning = create<{ readonly rules: readonly RuleView[] }>(() => ({
  rules: [],
}));

const BASE = "/api/v1/auto-signing";
const ruleUrl = (id: string): string => `${BASE}/rules/${encodeURIComponent(id)}`;

/** Reloads the rules (the runner says when they change). */
export async function loadRules(): Promise<void> {
  useAutoSigning.setState(await runnerFetch<{ rules: RuleView[] }>(BASE));
}

/** Makes a rule, or changes the one with this ID and starts it again. */
export async function saveRule(
  id: string | undefined,
  rule: RuleInput,
  password: string,
): Promise<void> {
  await runnerFetch(id === undefined ? `${BASE}/rules` : ruleUrl(id), {
    method: id === undefined ? "POST" : "PUT",
    body: { rule, password },
  });
  await loadRules();
}

export async function renewRule(id: string, hours: number, password: string): Promise<void> {
  await runnerFetch(`${ruleUrl(id)}/renew`, { method: "POST", body: { hours, password } });
  await loadRules();
}

export async function pauseRule(id: string): Promise<void> {
  await runnerFetch(`${ruleUrl(id)}/pause`, { method: "POST" });
  await loadRules();
}

export async function deleteRule(id: string): Promise<void> {
  await runnerFetch(ruleUrl(id), { method: "DELETE" });
  await loadRules();
}

export async function turnOnEverything(
  preset: {
    readonly vault: VaultKind;
    readonly overrideLimits: boolean;
    readonly hours: number;
    readonly capUsd?: string;
  },
  password: string,
): Promise<void> {
  await runnerFetch(`${BASE}/everything`, { method: "POST", body: { ...preset, password } });
  await loadRules();
}

/** Every rule and every schedule. */
export async function pauseAll(): Promise<void> {
  await runnerFetch(`${BASE}/pause-all`, { method: "POST" });
  await Promise.all([loadRules(), loadSchedules()]);
}

/** Goes on with paused rules and schedules of one vault: same expiry, and what is left of each. */
export async function resumePaused(
  vault: VaultKind,
  {
    rules,
    schedules,
  }: { readonly rules: readonly string[]; readonly schedules: readonly string[] },
  password: string,
): Promise<void> {
  await runnerFetch(`${BASE}/resume`, {
    method: "POST",
    body: { vault, rules, schedules, password },
  });
  await Promise.all([loadRules(), loadSchedules()]);
}
