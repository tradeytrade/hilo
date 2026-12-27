import type { Journal, RunRecord, RunStatus, StepRecord, StepResult } from "@hilo/engine";
import { and, count, desc, eq, inArray } from "drizzle-orm";
import type { HiloDatabase } from "./database";
import { runs, steps } from "./schema";

export interface RunRow {
  readonly id: string;
  readonly scriptId: string;
  readonly scriptName: string;
  readonly mode: string;
  /** The chain it ran on; runs from before this was recorded have none. */
  readonly chain: string | null;
  readonly triggerId: string;
  /** Steps journaled, loop iterations included. */
  readonly steps: number;
  readonly status: RunStatus | "running";
  readonly startedAt: number;
  readonly finishedAt: number | null;
}

/** The engine's write-ahead journal on SQLite (ADR-0009). Writes are synchronous and durable. */
export class SqliteJournal implements Journal {
  constructor(
    private readonly db: HiloDatabase,
    private readonly script: {
      readonly id: string;
      readonly name: string;
      readonly chain?: string;
    },
  ) {}

  getRun(runId: string): Promise<RunRecord | undefined> {
    const row = this.db.select().from(runs).where(eq(runs.id, runId)).get();
    return Promise.resolve(row && (JSON.parse(row.record) as RunRecord));
  }

  startRun(runId: string, run: RunRecord): Promise<void> {
    this.db
      .insert(runs)
      .values({
        id: runId,
        scriptId: this.script.id,
        scriptName: this.script.name,
        // The chain rides along with the engine's record, so the history can say where it ran.
        record: JSON.stringify(
          this.script.chain === undefined ? run : { ...run, chain: this.script.chain },
        ),
        startedAt: run.startedAt,
      })
      .run();
    return Promise.resolve();
  }

  getRunStatus(runId: string): Promise<RunStatus | undefined> {
    const row = this.db.select({ status: runs.status }).from(runs).where(eq(runs.id, runId)).get();
    return Promise.resolve((row?.status ?? undefined) as RunStatus | undefined);
  }

  finishRun(runId: string, status: RunStatus): Promise<void> {
    this.db.update(runs).set({ status, finishedAt: Date.now() }).where(eq(runs.id, runId)).run();
    return Promise.resolve();
  }

  getStep(runId: string, stepKey: string): Promise<StepRecord | undefined> {
    const row = this.db
      .select()
      .from(steps)
      .where(and(eq(steps.runId, runId), eq(steps.stepKey, stepKey)))
      .get();
    return Promise.resolve(row && (JSON.parse(row.record) as StepRecord));
  }

  startStep(runId: string, stepKey: string, step: StepRecord): Promise<void> {
    const record = JSON.stringify(step);
    this.db
      .insert(steps)
      .values({ runId, stepKey, record })
      .onConflictDoUpdate({ target: [steps.runId, steps.stepKey], set: { record } })
      .run();
    return Promise.resolve();
  }

  async completeStep(runId: string, stepKey: string, result: StepResult): Promise<void> {
    const step = await this.getStep(runId, stepKey);
    if (step === undefined) {
      throw new Error(`Step ${stepKey} was completed without being started.`);
    }
    await this.startStep(runId, stepKey, { ...step, result });
  }
}

/** Recent runs, newest first. */
export function listRuns(db: HiloDatabase, limit = 50): RunRow[] {
  const rows = db.select().from(runs).orderBy(desc(runs.startedAt)).limit(limit).all();
  const stepCounts = new Map(
    db
      .select({ runId: steps.runId, steps: count() })
      .from(steps)
      .where(
        inArray(
          steps.runId,
          rows.map((row) => row.id),
        ),
      )
      .groupBy(steps.runId)
      .all()
      .map((row) => [row.runId, row.steps]),
  );
  return rows.map((row) => {
    const record = JSON.parse(row.record) as RunRecord & { readonly chain?: string };
    return {
      id: row.id,
      scriptId: row.scriptId,
      scriptName: row.scriptName,
      mode: record.mode,
      chain: record.chain ?? null,
      triggerId: record.triggerId,
      steps: stepCounts.get(row.id) ?? 0,
      status: (row.status ?? "running") as RunRow["status"],
      startedAt: row.startedAt,
      finishedAt: row.finishedAt,
    };
  });
}
