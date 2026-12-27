import type { ErrorInfo, RunStatus, StepValues } from "./events";

/** What a completed step decided. Enough to replay it without running it. */
export interface StepResult {
  readonly outputs: StepValues;
  readonly next: readonly string[];
  readonly iterations?: readonly StepValues[];
  readonly stop?: { readonly status: "succeeded" | "failed"; readonly reason: string };
  /** Variables the step set, so a resumed run sees them. */
  readonly variables: StepValues;
  /** Loop items only: why the item failed, when the loop went on without it. */
  readonly failure?: ErrorInfo;
}

export interface RunRecord {
  /** Meaning of the script when the run started. A resume must match it. */
  readonly fingerprint: string;
  readonly triggerId: string;
  readonly mode: string;
  readonly startedAt: number;
}

export interface StepRecord {
  readonly nodeId: string;
  readonly startedAt: number;
  /** Inputs as first resolved. A resumed step reuses them, so it cannot turn into another payment. */
  readonly inputs: StepValues;
  readonly result?: StepResult;
}

/**
 * Write-ahead log of runs. Each write must be durable before its promise resolves. The runner
 * implements it on SQLite (Milestone 4); transactions are added by the runner (Milestone 5).
 */
export interface Journal {
  getRun(runId: string): Promise<RunRecord | undefined>;
  startRun(runId: string, run: RunRecord): Promise<void>;
  /** Undefined while the run is unfinished. */
  getRunStatus(runId: string): Promise<RunStatus | undefined>;
  finishRun(runId: string, status: RunStatus): Promise<void>;
  getStep(runId: string, stepKey: string): Promise<StepRecord | undefined>;
  startStep(runId: string, stepKey: string, step: StepRecord): Promise<void>;
  completeStep(runId: string, stepKey: string, result: StepResult): Promise<void>;
}

/** Journal kept in memory, as JSON text, so nothing that JSON cannot hold slips in. */
export class InMemoryJournal implements Journal {
  readonly #runs = new Map<string, { record: string; status?: RunStatus }>();
  readonly #steps = new Map<string, string>();

  getRun(runId: string): Promise<RunRecord | undefined> {
    const run = this.#runs.get(runId);
    return Promise.resolve(run && (JSON.parse(run.record) as RunRecord));
  }

  startRun(runId: string, run: RunRecord): Promise<void> {
    this.#runs.set(runId, { record: JSON.stringify(run) });
    return Promise.resolve();
  }

  getRunStatus(runId: string): Promise<RunStatus | undefined> {
    return Promise.resolve(this.#runs.get(runId)?.status);
  }

  finishRun(runId: string, status: RunStatus): Promise<void> {
    const run = this.#runs.get(runId);
    if (run !== undefined) {
      run.status = status;
    }
    return Promise.resolve();
  }

  getStep(runId: string, stepKey: string): Promise<StepRecord | undefined> {
    const step = this.#steps.get(`${runId} ${stepKey}`);
    return Promise.resolve(step === undefined ? undefined : (JSON.parse(step) as StepRecord));
  }

  startStep(runId: string, stepKey: string, step: StepRecord): Promise<void> {
    this.#steps.set(`${runId} ${stepKey}`, JSON.stringify(step));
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
