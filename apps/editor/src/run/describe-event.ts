import type { ExecutionMode, RunEvent } from "@hilo/engine";
import type { NetworkKey } from "@hilo/graph";
import { runPlace } from "./run-place";

export type ConsoleTone = "plain" | "ok" | "info" | "warn" | "error";

export interface ConsoleText {
  readonly tone: ConsoleTone;
  readonly text: string;
  readonly nodeId?: string;
  /** The loop item it belongs to, e.g. "2", or "2.1" inside nested loops. Counts from 1. */
  readonly item?: string;
}

/** "buy@repeat#1" → "2"; nested loops read outer to inner. Undefined outside a loop. */
function itemOf(event: RunEvent): string | undefined {
  if (!("stepKey" in event)) {
    return undefined;
  }
  const numbers = [...event.stepKey.matchAll(/#(\d+)/g)].map((match) => Number(match[1]) + 1);
  if (event.type === "loop:item") {
    numbers.push(event.index + 1);
  }
  return numbers.length === 0 ? undefined : numbers.join(".");
}

function shortHash(hash: string): string {
  return `${hash.slice(0, 6)}…${hash.slice(-4)}`;
}

/**
 * One console line for an event, or undefined for events that only drive the canvas. `mode` is where
 * the run executes: a simulated transaction must never read like a real one.
 */
export function describeEvent(
  event: RunEvent,
  titleOf: (nodeId: string) => string,
  mode: ExecutionMode,
  network: NetworkKey = "base",
): ConsoleText | undefined {
  const text = describe(event, titleOf, mode, network);
  const item = itemOf(event);
  return text === undefined || item === undefined ? text : { ...text, item };
}

function describe(
  event: RunEvent,
  titleOf: (nodeId: string) => string,
  mode: ExecutionMode,
  network: NetworkKey,
): ConsoleText | undefined {
  const simulated = mode === "simulation";
  switch (event.type) {
    case "run:started":
      return {
        tone: "info",
        text: `▶ ${runPlace(event.mode, network).long}, started by ${titleOf(event.triggerId)}`,
      };
    case "run:invalid":
      return { tone: "error", text: "The script has errors and was not run." };
    case "node:start":
      return {
        tone: "plain",
        text: titleOf(event.nodeId),
        nodeId: event.nodeId,
      };
    case "node:error":
      return {
        tone: "error",
        text: `${titleOf(event.nodeId)} ✗ ${event.error.message}`,
        nodeId: event.nodeId,
      };
    case "node:retry":
      return {
        tone: "warn",
        text:
          event.reason === undefined
            ? `${titleOf(event.nodeId)}: attempt ${String(event.attempt)} failed, trying again`
            : `${titleOf(event.nodeId)}: ${event.reason} Retrying in ${retryDelay(event.delayMs)} (attempt ${String(event.attempt + 1)}).`,
        nodeId: event.nodeId,
      };
    case "loop:item":
      return event.error === undefined
        ? undefined
        : {
            tone: "warn",
            text: `${titleOf(event.nodeId)}: this item failed (${String(event.failed)} of ${String(event.total)} so far); going on without it`,
            nodeId: event.nodeId,
          };
    case "log":
      return {
        tone: event.level === "warn" || event.level === "error" ? event.level : "info",
        text: event.message,
        nodeId: event.nodeId,
      };
    case "confirm:resolved":
      return {
        tone: event.approved ? "ok" : "warn",
        text: event.approved ? "Confirmed automatically (simulation)" : "Rejected",
        nodeId: event.nodeId,
      };
    case "tx:submitted":
      return {
        tone: "plain",
        text: simulated ? `${event.summary} (simulated)` : event.summary,
        nodeId: event.nodeId,
      };
    case "tx:confirmed":
      return simulated
        ? {
            tone: "ok",
            text: `✓ simulated: no transaction was sent (play hash ${shortHash(event.tx.hash)})`,
            nodeId: event.nodeId,
          }
        : { tone: "ok", text: `✓ confirmed ${shortHash(event.tx.hash)}`, nodeId: event.nodeId };
    case "tx:failed":
      return { tone: "error", text: `✗ ${event.reason}`, nodeId: event.nodeId };
    case "run:finished":
      return event.status === "succeeded"
        ? { tone: "ok", text: "■ Finished" }
        : {
            tone: event.status === "failed" ? "error" : "warn",
            text: `■ ${event.status === "failed" ? "Failed" : "Stopped"}${event.error === undefined ? "" : `: ${event.error.message}`}`,
          };
    default:
      return undefined;
  }
}

/** "0.6 s", "4 s". */
function retryDelay(ms: number): string {
  return ms < 1_000 ? `${(ms / 1_000).toFixed(1)} s` : `${String(Math.round(ms / 1_000))} s`;
}
