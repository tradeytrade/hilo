/** Global emergency stop. Tripping it aborts every run that uses it, until it is reset. */
export class KillSwitch {
  #reason: string | undefined;
  readonly #listeners = new Set<() => void>();

  get tripped(): boolean {
    return this.#reason !== undefined;
  }

  get reason(): string | undefined {
    return this.#reason;
  }

  trip(reason = "The kill switch was pressed."): void {
    if (this.tripped) {
      return;
    }
    this.#reason = reason;
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }

  reset(): void {
    this.#reason = undefined;
  }

  /** Calls `listener` when tripped. Returns a function that unsubscribes. */
  onTrip(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }
}
