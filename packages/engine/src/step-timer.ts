import { raceAbort, type Clock } from "./clock";
import { HiloError } from "./errors";

/** Aborts a step that takes too long. Can be paused while waiting for the user. */
export class StepTimer {
  #remaining: number;
  #armed: { since: number; cancel: AbortController } | undefined;

  constructor(
    private readonly clock: Clock,
    private readonly limitMs: number | null,
    private readonly step: AbortController,
    private readonly title: string,
  ) {
    this.#remaining = limitMs ?? 0;
  }

  resume(): void {
    if (this.limitMs === null || this.#armed !== undefined) {
      return;
    }
    const cancel = new AbortController();
    this.#armed = { since: this.clock.now(), cancel };
    this.clock.sleep(this.#remaining, cancel.signal).then(
      () => {
        this.step.abort(
          new HiloError(
            "timeout",
            `${this.title} took longer than ${String((this.limitMs ?? 0) / 1000)} s and was stopped.`,
          ),
        );
      },
      () => {
        // Paused or finished in time.
      },
    );
  }

  pause(): void {
    if (this.#armed === undefined) {
      return;
    }
    this.#remaining = Math.max(0, this.#remaining - (this.clock.now() - this.#armed.since));
    this.#armed.cancel.abort();
    this.#armed = undefined;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    this.resume();
    try {
      return await raceAbort(work(), this.step.signal);
    } finally {
      this.pause();
    }
  }
}
