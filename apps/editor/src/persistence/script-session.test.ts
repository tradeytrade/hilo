import { weeklyDca } from "@hilo/nodes";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyGraph, useDocStore } from "../document/doc-store";
import { createNode } from "../document/node-types";
import { useRunStore } from "../run/run-store";
import { createMemoryRepository, type ScriptRepository } from "./script-repository";
import {
  exportScript,
  importScript,
  newScript,
  openCopy,
  openScript,
  saveNow,
  saveToRunner,
  setRepository,
  startSession,
  useSession,
} from "./script-session";

const doc = () => useDocStore.getState().doc;

describe("script session", () => {
  let repository: ScriptRepository;
  beforeEach(() => {
    localStorage.clear();
    repository = createMemoryRepository();
    setRepository(repository);
    useDocStore.getState().load(emptyGraph());
    useSession.setState({ saveState: "saved", scripts: [], storage: "browser" });
  });

  it("autosaves a moment after an edit, and restores the last script", async () => {
    vi.useFakeTimers();
    try {
      const stop = await startSession();
      useDocStore.getState().rename("Mine");
      expect(useSession.getState().saveState).toBe("unsaved");
      await vi.advanceTimersByTimeAsync(1_000);
      expect(useSession.getState().saveState).toBe("saved");
      stop();
      const { id } = doc();
      useDocStore.getState().load(emptyGraph());
      const stopAgain = await startSession();
      expect(doc()).toMatchObject({ id, name: "Mine" });
      stopAgain();
    } finally {
      vi.useRealTimers();
    }
  });

  it("never replaces work begun while the last script was still being read", async () => {
    const saved = { ...emptyGraph(), name: "Restored" };
    await repository.save(saved);
    localStorage.setItem("hilo:last-script", saved.id);
    let release: () => void = () => undefined;
    const slow: ScriptRepository = {
      ...repository,
      load: async (id) => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return repository.load(id);
      },
    };
    setRepository(slow);
    const starting = startSession();
    // Before the read finishes, the user starts a new script and names it.
    useDocStore.getState().rename("New work");
    release();
    const stop = await starting;
    expect(doc().name).toBe("New work");
    stop();
  });

  it("keeps a copy in this browser of what it saves to the runner, to open while it is offline", async () => {
    const stop = await startSession();
    const runner = createMemoryRepository();
    await saveToRunner(runner);
    useDocStore.getState().rename("Made while connected");
    await saveNow();
    expect(await runner.load(doc().id)).toMatchObject({ name: "Made while connected" });
    expect(await repository.load(doc().id)).toMatchObject({ name: "Made while connected" });
    stop();
  });

  it("saves unsaved work before opening another script", async () => {
    const stop = await startSession();
    useDocStore.getState().rename("Keep me");
    const { id } = doc();
    await newScript();
    expect(doc().name).toBe("Untitled script");
    await openScript(id);
    expect(doc().name).toBe("Keep me");
    expect(useSession.getState().scripts).toHaveLength(2);
    stop();
  });

  it("opens the new script at once, so a block added while the old one saves is kept", async () => {
    const stop = await startSession();
    useDocStore.getState().rename("Old work");
    const old = doc().id;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    setRepository({
      ...repository,
      save: async (graph) => {
        await gate;
        await repository.save(graph);
      },
    });
    const opening = newScript();
    // The old script is still being saved when the user drops a block.
    expect(doc().name).toBe("Untitled script");
    useDocStore.getState().add({ nodes: [createNode("output.log", { x: 0, y: 0 })] });
    release();
    setRepository(repository);
    await opening;
    expect(doc().nodes.map(({ type }) => type)).toEqual(["output.log"]);
    expect(await repository.load(old)).toMatchObject({ name: "Old work" });
    stop();
  });

  it("opens examples and imports as copies that never overwrite", async () => {
    await openCopy(weeklyDca);
    expect(doc().id).not.toBe(weeklyDca.id);
    const { fileName, text } = exportScript();
    expect(fileName).toBe("weekly-investment.hilo.json");
    const before = doc();
    expect(await importScript(text)).toEqual([]);
    expect(doc().id).not.toBe(before.id);
    expect(doc().nodes).toEqual(before.nodes);
  });

  it("says when the script it replaced could not be saved, and still opens the new one", async () => {
    const stop = await startSession();
    useDocStore.getState().rename("Unsaved work");
    setRepository({ ...repository, save: () => Promise.reject(new Error("Runner offline.")) });
    await newScript();
    expect(doc().name).toBe("Untitled script");
    const texts = useRunStore.getState().lines.map(({ text }) => text);
    expect(texts).toContainEqual(
      expect.stringMatching(/"Unsaved work".*Runner offline\..*last saved/),
    );
    stop();
  });

  it("explains a file that cannot be imported and keeps the open script", async () => {
    const before = doc();
    expect(await importScript("nope")).toEqual(["This file is not JSON."]);
    expect((await importScript("{}"))[0]).toMatch(/not a Hilo script/);
    expect(doc()).toBe(before);
  });

  it("reports a failed save", async () => {
    setRepository({ ...repository, save: () => Promise.reject(new Error("Disk full.")) });
    await saveNow();
    expect(useSession.getState().saveState).toBe("failed");
    expect(useRunStore.getState().lines.at(-1)?.text).toMatch(/Disk full.*Export/);
  });

  it("reports a damaged script and keeps working without storage", async () => {
    await openScript("missing");
    expect(useRunStore.getState().lines.at(-1)?.text).toMatch(/could not be opened/);
    setRepository({ ...repository, list: () => Promise.reject(new Error("blocked")) });
    const stop = await startSession();
    expect(useRunStore.getState().lines.at(-1)?.text).toMatch(/blocks storage/);
    stop();
  });

  it("names an export even when the script name has no letters", () => {
    useDocStore.getState().rename("!!!");
    expect(exportScript().fileName).toBe("script.hilo.json");
  });
});
