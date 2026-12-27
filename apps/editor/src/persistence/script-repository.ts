import { parseGraph, type Graph } from "@hilo/graph";

export interface ScriptInfo {
  readonly id: string;
  readonly name: string;
  readonly updatedAt: number;
}

export interface ScriptRepository {
  list: () => Promise<ScriptInfo[]>;
  load: (id: string) => Promise<Graph | undefined>;
  save: (graph: Graph) => Promise<void>;
}

/**
 * Saves to `primary` and keeps a copy in `copy`, read only when `primary` cannot be reached: the
 * editor opens the last script from this browser before it knows whether the runner is there.
 */
export function withCopy(primary: ScriptRepository, copy: ScriptRepository): ScriptRepository {
  return {
    list: () => primary.list(),
    load: (id) => primary.load(id),
    save: async (graph) => {
      await primary.save(graph);
      // Only a fallback: a browser that blocks storage still saves to the runner.
      await copy.save(graph).catch(() => undefined);
    },
  };
}

interface StoredScript extends ScriptInfo {
  readonly graph: unknown;
}

const DB_NAME = "hilo";
const STORE = "scripts";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      resolve(req.result);
    };
    req.onerror = () => {
      reject(req.error ?? new Error("The browser database failed."));
    };
  });
}

function open(): Promise<IDBDatabase> {
  const req = indexedDB.open(DB_NAME, 1);
  req.onupgradeneeded = () => {
    req.result.createObjectStore(STORE, { keyPath: "id" });
  };
  return request(req);
}

/** Scripts saved in this browser. Milestone 4 adds saving to the runner. */
export function createBrowserRepository(): ScriptRepository {
  let db: Promise<IDBDatabase> | undefined;
  const store = async (mode: IDBTransactionMode): Promise<IDBObjectStore> => {
    db ??= open();
    return (await db).transaction(STORE, mode).objectStore(STORE);
  };
  return {
    list: async () => {
      const all = (await request((await store("readonly")).getAll())) as StoredScript[];
      return all
        .map(({ id, name, updatedAt }) => ({ id, name, updatedAt }))
        .sort((a, b) => b.updatedAt - a.updatedAt);
    },
    load: async (id) => {
      const found = (await request((await store("readonly")).get(id))) as StoredScript | undefined;
      const parsed = found === undefined ? undefined : parseGraph(found.graph);
      return parsed?.ok === true ? parsed.graph : undefined;
    },
    save: async (graph) => {
      const record: StoredScript = {
        id: graph.id,
        name: graph.name,
        updatedAt: Date.now(),
        graph: JSON.parse(JSON.stringify(graph)),
      };
      await request((await store("readwrite")).put(record));
    },
  };
}

/** For tests and for browsers that block storage. Forgets everything on reload. */
export function createMemoryRepository(): ScriptRepository {
  const scripts = new Map<string, StoredScript>();
  return {
    list: () => Promise.resolve([...scripts.values()].sort((a, b) => b.updatedAt - a.updatedAt)),
    load: (id) => {
      const parsed = parseGraph(scripts.get(id)?.graph);
      return Promise.resolve(parsed.ok ? parsed.graph : undefined);
    },
    save: (graph) => {
      scripts.set(graph.id, { id: graph.id, name: graph.name, updatedAt: Date.now(), graph });
      return Promise.resolve();
    },
  };
}
