import { parseGraph, type Graph } from "@hilo/graph";
import { create } from "zustand";
import { emptyGraph, useDocStore } from "../document/doc-store";
import { newId } from "../document/ids";
import { log, resetTrace } from "../run/run-store";
import { createRunnerRepository } from "../runner/runner-repository";
import {
  createBrowserRepository,
  createMemoryRepository,
  type ScriptInfo,
  type ScriptRepository,
  withCopy,
} from "./script-repository";

export type SaveState = "saved" | "unsaved" | "saving" | "failed";

interface SessionState {
  readonly saveState: SaveState;
  /** Where scripts are saved: this browser, or the runner once connected. */
  readonly storage: "browser" | "runner";
  readonly scripts: readonly ScriptInfo[];
}

export const useSession = create<SessionState>(() => ({
  saveState: "saved",
  storage: "browser",
  scripts: [],
}));

const LAST_SCRIPT = "hilo:last-script";
const AUTOSAVE_MS = 1_000;

let repository: ScriptRepository =
  typeof indexedDB === "undefined" ? createMemoryRepository() : createBrowserRepository();
let timer: ReturnType<typeof setTimeout> | undefined;
let markStarted: () => void = () => undefined;
/** Settles once startSession has restored the last script from this browser. */
const sessionStarted = new Promise<void>((resolve) => {
  markStarted = resolve;
});

export function setRepository(replacement: ScriptRepository): void {
  repository = replacement;
}

/**
 * Saves to the runner from now on. The first time, copies this browser's scripts there, so nothing
 * made before connecting is lost.
 */
export async function saveToRunner(
  remote: ScriptRepository = createRunnerRepository(),
): Promise<void> {
  if (useSession.getState().storage === "runner") {
    return;
  }
  // The browser copy must be restored first, or it could overwrite what the runner holds.
  await sessionStarted;
  try {
    const saved = await remote.list();
    if (saved.length === 0) {
      for (const { id } of await repository.list()) {
        const graph = await repository.load(id);
        if (graph !== undefined) {
          await remote.save(graph);
        }
      }
    }
    // This browser keeps a copy, so the last script still opens while the runner is offline.
    repository = withCopy(remote, repository);
    useSession.setState({ storage: "runner" });
    // The last script may live only in the runner. Open it, unless work has already begun.
    const last = lastScript();
    const { doc } = useDocStore.getState();
    const untouched = doc.nodes.length === 0 && useSession.getState().saveState === "saved";
    if (last !== null && last !== doc.id && untouched && saved.some(({ id }) => id === last)) {
      const graph = await remote.load(last);
      if (graph !== undefined) {
        showUnlessChanged(graph, doc);
      }
    }
    await saveNow();
  } catch (error) {
    log({
      tone: "warn",
      text: `Scripts stay in this browser: ${error instanceof Error ? error.message : String(error)}`,
    });
  }
}

function rememberLast(id: string): void {
  try {
    localStorage.setItem(LAST_SCRIPT, id);
  } catch {
    // Only a convenience; storage may be blocked.
  }
}

function lastScript(): string | null {
  try {
    return localStorage.getItem(LAST_SCRIPT);
  } catch {
    return null;
  }
}

async function refreshList(): Promise<void> {
  useSession.setState({ scripts: await repository.list() });
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Saves the open script now. */
export async function saveNow(): Promise<void> {
  clearTimeout(timer);
  const { doc } = useDocStore.getState();
  useSession.setState({ saveState: "saving" });
  try {
    await repository.save(doc);
    rememberLast(doc.id);
    await refreshList();
    // An edit made while saving keeps the script unsaved.
    useSession.setState({
      saveState: useDocStore.getState().doc === doc ? "saved" : "unsaved",
    });
  } catch (error) {
    useSession.setState({ saveState: "failed" });
    log({
      tone: "error",
      text: `Could not save: ${reasonOf(error)} Export the script to keep a copy.`,
    });
  }
}

function show(graph: Graph): void {
  useDocStore.getState().load(graph);
  resetTrace();
}

/**
 * Shows a script read at startup, unless the open document changed while it was read: a new
 * script, or a block added, is the user's work and must not be replaced.
 */
function showUnlessChanged(graph: Graph, before: Graph): void {
  if (useDocStore.getState().doc === before) {
    show(graph);
  }
}

/**
 * Opens another script at once, then saves the one it replaced. Showing it only after that save
 * would put a block dropped meanwhile into the old script, and then throw it away.
 */
async function replaceWith(graph: Graph): Promise<void> {
  const previous = useDocStore.getState().doc;
  const unsaved = useSession.getState().saveState !== "saved";
  show(graph);
  if (unsaved) {
    try {
      await repository.save(previous);
    } catch (error) {
      log({
        tone: "error",
        text: `Could not save "${previous.name}" before opening the next script: ${reasonOf(error)} Its last saved version is kept.`,
      });
    }
  }
  await saveNow();
}

export async function openScript(id: string): Promise<void> {
  const graph = await repository.load(id);
  if (graph === undefined) {
    log({ tone: "error", text: "That script could not be opened: its saved data is damaged." });
    return;
  }
  await replaceWith(graph);
}

export function newScript(): Promise<void> {
  return replaceWith(emptyGraph());
}

/** Opens a copy, so examples and imports never overwrite a saved script. */
export function openCopy(graph: Graph): Promise<void> {
  return replaceWith({ ...graph, id: newId("scr") });
}

/** Imports exported JSON. Returns the problems if it is not a valid script. */
export async function importScript(text: string): Promise<readonly string[]> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return ["This file is not JSON."];
  }
  const parsed = parseGraph(json);
  if (!parsed.ok) {
    return parsed.errors;
  }
  await openCopy(parsed.graph);
  return [];
}

export function exportScript(): { readonly fileName: string; readonly text: string } {
  const { doc } = useDocStore.getState();
  const slug = doc.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return {
    fileName: `${slug === "" ? "script" : slug}.hilo.json`,
    text: `${JSON.stringify(doc, null, 2)}\n`,
  };
}

/** Restores the last script and starts autosaving. Returns a function that stops it. */
export async function startSession(): Promise<() => void> {
  try {
    const id = lastScript();
    const before = useDocStore.getState().doc;
    const graph = id === null ? undefined : await repository.load(id);
    if (graph !== undefined) {
      showUnlessChanged(graph, before);
    }
    await refreshList();
  } catch {
    repository = createMemoryRepository();
    log({
      tone: "warn",
      text: "This browser blocks storage, so scripts are lost on reload. Export them to keep them.",
    });
  }
  markStarted();
  const off = useDocStore.subscribe((state, before) => {
    if (state.doc !== before.doc) {
      useSession.setState({ saveState: "unsaved" });
      clearTimeout(timer);
      timer = setTimeout(() => void saveNow(), AUTOSAVE_MS);
    }
  });
  const flush = (): void => {
    if (document.visibilityState === "hidden" && useSession.getState().saveState === "unsaved") {
      void saveNow();
    }
  };
  document.addEventListener("visibilitychange", flush);
  return () => {
    clearTimeout(timer);
    off();
    document.removeEventListener("visibilitychange", flush);
  };
}
