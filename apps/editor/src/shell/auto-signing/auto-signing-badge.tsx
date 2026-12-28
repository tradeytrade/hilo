import { vaultOfNetwork } from "@hilo/graph";
import { clsx } from "clsx";
import { PenLine } from "lucide-react";
import type { ReactElement } from "react";
import { useAutoSigning } from "../../runner/auto-signing-store";
import { useRunner } from "../../runner/runner-store";
import { useSchedules } from "../../runner/schedules-store";
import { useUi } from "../../ui-store";
import { timeLeft } from "./rule-text";
import { useNow } from "./use-now";

const SOON_MS = 3 * 24 * 3_600_000;

function counted(rules: number, schedules: number): string {
  const part = (count: number, one: string): string[] =>
    count === 0 ? [] : [`${String(count)} ${one}${count === 1 ? "" : "s"}`];
  return [...part(rules, "rule"), ...part(schedules, "schedule")].join(", ");
}

/**
 * Always in the top bar while something may sign without asking: amber on test networks, red on
 * mainnet. While nothing does, it says what is paused and can be resumed.
 */
export function AutoSigningBadge(): ReactElement | null {
  const connected = useRunner((state) => state.connection.state === "connected");
  const rules = useAutoSigning((state) => state.rules);
  const schedules = useSchedules((state) => state.schedules);
  const now = useNow();
  if (!connected) {
    return null;
  }
  const on = {
    rules: rules.filter(({ state }) => state === "active"),
    schedules: schedules.filter(({ state }) => state === "active"),
  };
  const paused = {
    rules: rules.filter(({ state }) => state === "paused"),
    schedules: schedules.filter(({ resumable }) => resumable),
  };
  const active = on.rules.length + on.schedules.length > 0;
  if (!active && paused.rules.length + paused.schedules.length === 0) {
    return null;
  }
  const mainnet =
    on.rules.some(({ vault }) => vault === "mainnet") ||
    on.schedules.some(({ mode }) => vaultOfNetwork(mode) === "mainnet");
  const ends = [
    ...on.rules.map(({ expiresAt }) => expiresAt),
    ...on.schedules.flatMap(({ grant }) => (grant === undefined ? [] : [grant.expiresAt])),
  ];
  const shortest = Math.min(...ends) - now;
  const count = counted(on.rules.length, on.schedules.length);
  const text = active
    ? `${mainnet ? "AUTO-SIGNING ON MAINNET" : "Auto-signing"}: ${count}`
    : `Paused: ${counted(paused.rules.length, paused.schedules.length)}`;
  const time =
    !active || ends.length === 0
      ? ""
      : `${shortest < SOON_MS ? "expires in" : ""} ${timeLeft(shortest)}${shortest < SOON_MS ? "" : " left"}`.trim();
  const name = `${text}${time === "" ? "" : `, ${time}`}`;
  return (
    <button
      type="button"
      aria-label={name}
      data-auto-signing=""
      title={`${name}. ${active ? "It signs what they cover without asking" : "Review and resume"}.`}
      className={clsx(
        "flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs whitespace-nowrap",
        !active && "border-line text-muted hover:text-ink",
        active && !mainnet && "border-warn text-warn",
        mainnet && "border-mainnet bg-mainnet font-semibold text-on-fill motion-safe:animate-pulse",
      )}
      onClick={() => {
        useUi.setState({ settings: true, settingsPage: "auto-signing" });
      }}
    >
      <PenLine className="size-3.5" aria-hidden="true" />
      {/* The button's name says it all; a window under 1900 px shows the short form. */}
      <span className="max-[1900px]:hidden">{name}</span>
      <span className="min-[1901px]:hidden">
        {active ? (mainnet ? "AUTO-SIGNING" : "Auto-signing") : "Paused"}
      </span>
    </button>
  );
}
