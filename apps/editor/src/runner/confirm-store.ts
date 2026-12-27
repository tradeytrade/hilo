import { create } from "zustand";
import { runnerFetch } from "./client";
import type { ConfirmationView } from "./types";

interface ConfirmState {
  /** Waiting for an answer, oldest first. The dialog shows the first. */
  readonly pending: readonly ConfirmationView[];
  /** Bumped when a transaction changes, so the history reloads. */
  readonly txVersion: number;
}

export const useConfirmations = create<ConfirmState>(() => ({ pending: [], txVersion: 0 }));

export function confirmationAsked(request: ConfirmationView): void {
  useConfirmations.setState(({ pending }) => ({
    pending: pending.some((known) => known.id === request.id) ? pending : [...pending, request],
  }));
}

/** Answered (here or in another tab), declined, or ended with its run. */
export function confirmationClosed(id: string): void {
  useConfirmations.setState(({ pending }) => ({
    pending: pending.filter((request) => request.id !== id),
  }));
}

export function transactionChanged(): void {
  useConfirmations.setState(({ txVersion }) => ({ txVersion: txVersion + 1 }));
}

/** After (re)connecting: the questions that were asked while this tab was away. */
export async function loadConfirmations(): Promise<void> {
  const { confirmations } = await runnerFetch<{ confirmations: ConfirmationView[] }>(
    "/api/v1/confirmations",
  );
  useConfirmations.setState({ pending: confirmations });
}

/**
 * Sends the user's answer. An approval names the exact transaction it approves (its digest); a
 * step-up approval carries the vault password. Throws the runner's message if refused.
 */
export async function answerConfirmation(
  request: ConfirmationView,
  answer:
    | { readonly approve: false }
    | ({ readonly approve: true } & {
        readonly password?: string | undefined;
        /** What was typed for `typeNetwork` and `typeAllow`. */
        readonly network?: string | undefined;
        readonly allow?: string | undefined;
      }),
): Promise<void> {
  await runnerFetch(`/api/v1/confirmations/${request.id}`, {
    method: "POST",
    // JSON leaves out what was not asked for.
    body: answer.approve ? { ...answer, digest: request.digest } : answer,
  });
  confirmationClosed(request.id);
}
