import { EXECUTION_MODES, type ExecutionMode } from "@hilo/engine";
import { create } from "zustand";
import type { PinRef } from "./document/connections";
import type { Point } from "./document/doc-store";

export interface QuickAddRequest {
  /** Where the menu opens, in window pixels. */
  readonly screen: Point;
  /** Where the block goes, in canvas coordinates. */
  readonly at: Point;
  /** The pin a wire was dropped from; only compatible blocks are offered. */
  readonly from?: { readonly pin: PinRef; readonly side: "source" | "target" };
}

export type InspectorTab = "wallets" | "properties" | "history" | "schedules";

export type SettingsPage = "mainnet" | "auto-signing";

interface UiState {
  readonly mode: ExecutionMode;
  readonly inspectorTab: InspectorTab;
  readonly consoleHeight: number;
  readonly quickAdd: QuickAddRequest | undefined;
  readonly cheatsheet: boolean;
  readonly settings: boolean;
  readonly settingsPage: SettingsPage;
  /** Short message over the canvas, e.g. why a wire was refused. */
  readonly notice: string | undefined;
}

const LAST_MODE = "hilo:last-mode";

/** The mode used last in this browser; Simulation the first time. */
export function lastMode(): ExecutionMode {
  try {
    const saved = localStorage.getItem(LAST_MODE);
    return EXECUTION_MODES.find((mode) => mode === saved) ?? "simulation";
  } catch {
    return "simulation";
  }
}

export function rememberMode(mode: ExecutionMode): void {
  try {
    localStorage.setItem(LAST_MODE, mode);
  } catch {
    // Only a convenience; storage may be blocked.
  }
}

export const useUi = create<UiState>(() => ({
  mode: lastMode(),
  inspectorTab: "properties",
  consoleHeight: 150,
  quickAdd: undefined,
  cheatsheet: false,
  settings: false,
  settingsPage: "mainnet",
  notice: undefined,
}));

export function clearNotice(): void {
  useUi.setState({ notice: undefined });
}

const NOTICE_MS = 4_000;
let timer: ReturnType<typeof setTimeout> | undefined;

export function showNotice(text: string): void {
  clearTimeout(timer);
  useUi.setState({ notice: text });
  timer = setTimeout(clearNotice, NOTICE_MS);
}
