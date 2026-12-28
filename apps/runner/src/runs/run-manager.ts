import {
  KillSwitch,
  runGraph,
  type ExecutionMode,
  type RunEvent,
  type RunResult,
} from "@hilo/engine";
import { MAINNET_OFF } from "@hilo/chain";
import { findChain, vaultOfNetwork, type Graph, type VaultKind } from "@hilo/graph";
import { nodeRegistry } from "@hilo/nodes";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import type { HiloDatabase } from "../db/database";
import { runs } from "../db/schema";
import { SqliteJournal } from "../db/sqlite-journal";
import { RequestError } from "../http/errors";
import type { RunnerHost } from "./runner-host";

/** The modes the runner runs, named like the kind of network they use. */
export const RUNNER_MODES = ["fork", "testnet", "mainnet"] as const;

export type RunnerMode = (typeof RUNNER_MODES)[number];

/** Whether mainnet runs may start, and what a mainnet still needs in `.env`. */
export interface MainnetAccess {
  readonly enabled: () => boolean;
  readonly problem: (chainKey: string) => string | undefined;
}

/** For scheduled runs. */
export interface ScheduledRunOptions {
  /** The grant it signs with (ADR-0019); bound for the run's lifetime. */
  readonly grantId: string;
  readonly onFinished: (result: RunResult) => void;
}

/** Binds a run to its grant. Implemented by `Grants`. */
export interface GrantBinding {
  bindRun(runId: string, grantId: string): void;
  unbindRun(runId: string): void;
}

/** Runs scripts in the runner, journaled in SQLite, with events pushed to the editors. */
export class RunManager {
  readonly #active = new Map<string, { controller: AbortController; mode: RunnerMode }>();

  constructor(
    private readonly db: HiloDatabase,
    private readonly host: (mode: RunnerMode) => RunnerHost,
    private readonly emit: (event: RunEvent) => void,
    /** Shared with the pre-flight pipeline, which checks it before signing. */
    readonly killSwitch: KillSwitch = new KillSwitch(),
    private readonly grants?: GrantBinding,
    private readonly mainnet: MainnetAccess = {
      enabled: () => false,
      problem: () => undefined,
    },
  ) {}

  /** Whether a run is still going. */
  isActive(runId: string): boolean {
    return this.#active.has(runId);
  }

  get active(): number {
    return this.#active.size;
  }

  /** How many runs are going on the networks of one vault. */
  activeIn(vault: VaultKind): number {
    return [...this.#active.values()].filter(({ mode }) => vaultOfNetwork(mode) === vault).length;
  }

  /**
   * Starts a run and returns its ID at once; progress arrives as events. With `resume`, continues
   * an interrupted run instead: finished steps are skipped, and a step that already signed settles
   * the transaction it signed (it never signs again).
   */
  start(
    graph: Graph,
    triggerId: string,
    mode: RunnerMode,
    resume?: string,
    scheduled?: ScheduledRunOptions,
  ): string {
    if (this.killSwitch.tripped) {
      throw new RequestError(
        409,
        `The kill switch is on (${this.killSwitch.reason ?? "pressed"}). Reset it in the editor before starting a run.`,
      );
    }
    const chain = findChain(graph.settings.chainDefault);
    if (mode === "mainnet" && !this.mainnet.enabled()) {
      throw new RequestError(400, MAINNET_OFF);
    }
    if (chain?.network !== mode) {
      throw new RequestError(
        400,
        `A ${mode} run needs a ${mode} network as the script's default, not ${chain?.name ?? graph.settings.chainDefault}.`,
      );
    }
    const problem = mode === "mainnet" ? this.mainnet.problem(chain.key) : undefined;
    if (problem !== undefined) {
      throw new RequestError(400, problem);
    }
    if (resume !== undefined) {
      if (this.#active.has(resume)) {
        throw new RequestError(409, "That run is still running. Stop it before resuming it.");
      }
      if (
        this.db.select({ id: runs.id }).from(runs).where(eq(runs.id, resume)).get() === undefined
      ) {
        throw new RequestError(404, "There is no such run to resume.");
      }
    }
    const runId = resume ?? randomUUID();
    const controller = new AbortController();
    this.#active.set(runId, { controller, mode });
    if (scheduled !== undefined) {
      this.grants?.bindRun(runId, scheduled.grantId);
    }
    void runGraph({
      runId,
      graph,
      registry: nodeRegistry,
      triggerId,
      mode: mode satisfies ExecutionMode,
      mainnetEnabled: this.mainnet.enabled(),
      host: this.host(mode),
      journal: new SqliteJournal(this.db, {
        id: graph.id,
        name: graph.name,
        chain: graph.settings.chainDefault,
      }),
      killSwitch: this.killSwitch,
      signal: controller.signal,
      onEvent: this.emit,
    })
      .then((result) => {
        scheduled?.onFinished(result);
      })
      .finally(() => {
        this.#active.delete(runId);
        this.grants?.unbindRun(runId);
      });
    return runId;
  }

  cancel(runId: string): void {
    const active = this.#active.get(runId);
    if (active === undefined) {
      throw new RequestError(404, "That run is not running.");
    }
    active.controller.abort();
  }
}
