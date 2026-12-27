import { ChainError } from "@hilo/chain";

/** How long the RPC may fail, without a pause, before waiting for a transaction gives up. */
const PATIENCE_MS = 60_000;

/**
 * One failed look says nothing about a transaction that was sent, so waiting goes on through a short
 * RPC failure. Only a long one ends the wait, and its error says the outcome is unknown.
 */
export class Patience {
  #failingSince: number | undefined;

  /** The RPC answered. */
  answered(): void {
    this.#failingSince = undefined;
  }

  /** A look failed: throws its error if it is not the RPC's, or if the RPC has failed for too long. */
  failed(error: unknown): void {
    if (!(error instanceof ChainError)) {
      throw error;
    }
    this.#failingSince ??= Date.now();
    if (Date.now() - this.#failingSince >= PATIENCE_MS) {
      throw error;
    }
  }
}
