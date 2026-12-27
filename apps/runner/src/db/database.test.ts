import { runGraph, type RunStatus } from "@hilo/engine";
import { emptyTestGraph } from "../testing/graphs";
import { createWeeklyDcaWorld, nodeRegistry, weeklyDca } from "@hilo/nodes";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MIGRATIONS_DIR } from "../paths";
import { openDatabase, type HiloDatabase } from "./database";
import { ScriptStore } from "./script-store";
import { backupFlag, getSetting, setSetting } from "./settings";
import { SqliteJournal, listRuns } from "./sqlite-journal";

describe("database", () => {
  let dir: string;
  let db: HiloDatabase;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hilo-db-"));
    db = openDatabase(dir, MIGRATIONS_DIR);
  });

  afterEach(() => {
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("migrates idempotently and keeps settings", () => {
    setSetting(db, "a", "1");
    setSetting(db, "a", "2");
    db.$client.close();
    db = openDatabase(dir, MIGRATIONS_DIR);
    expect(getSetting(db, "a")).toBe("2");
    const flag = backupFlag(db);
    expect(flag.get()).toBe(false);
    flag.set(true);
    expect(flag.get()).toBe(true);
  });

  it("stores and lists scripts, and ignores damaged ones", () => {
    const store = new ScriptStore(db);
    store.save(weeklyDca, 1);
    store.save(emptyTestGraph("other"), 2);
    expect(store.list().map((script) => script.name)).toEqual(["Other", "Weekly investment"]);
    expect(store.get(weeklyDca.id)).toEqual(weeklyDca);
    db.$client.prepare("update scripts set graph = '{' where id = ?").run(weeklyDca.id);
    expect(store.get(weeklyDca.id)).toBeUndefined();
    store.delete("other");
    expect(store.list()).toHaveLength(1);
  });

  it("journals a run, and resumes it from the database", async () => {
    const journal = new SqliteJournal(db, {
      id: weeklyDca.id,
      name: weeklyDca.name,
      chain: "anvil-base-fork",
    });
    const world = createWeeklyDcaWorld();
    const controller = new AbortController();
    let submitted = 0;
    const start = (signal?: AbortSignal): Promise<{ status: RunStatus }> =>
      runGraph({
        runId: "run1",
        graph: weeklyDca,
        registry: nodeRegistry,
        triggerId: "schedule",
        mode: "simulation",
        host: world,
        journal,
        ...(signal === undefined ? {} : { signal }),
        onEvent: (event) => {
          submitted += event.type === "tx:submitted" ? 1 : 0;
          if (submitted === 3) {
            controller.abort();
          }
        },
      });
    expect((await start(controller.signal)).status).toBe("cancelled");
    expect(listRuns(db)).toMatchObject([{ id: "run1", status: "cancelled", mode: "simulation" }]);
    expect((await start()).status).toBe("succeeded");
    expect(world.txCount).toBe(9);
    expect(listRuns(db)[0]?.status).toBe("succeeded");
    // What the history needs after a reload: where it ran, from which trigger, how far it got.
    expect(listRuns(db)[0]).toMatchObject({ chain: "anvil-base-fork", triggerId: "schedule" });
    expect(listRuns(db)[0]?.steps).toBeGreaterThan(3);
  });
});
