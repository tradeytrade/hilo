import { create } from "zustand";
import { runnerFetch } from "./client";
import { refreshWallets, useRunner } from "./runner-store";
import type { RemovalView } from "./types";

/** How long the runner keeps a check (its `CHECK_TTL_MS`). */
export const CHECK_TTL_MS = 60_000;

interface RemovalState {
  /** What the runner knows per wallet without reading networks, or after a check. */
  readonly reviews: ReadonlyMap<string, RemovalView>;
  /** Wallets whose networks are being read now. */
  readonly checking: ReadonlySet<string>;
}

export const useRemovals = create<RemovalState>(() => ({
  reviews: new Map(),
  checking: new Set(),
}));

function setReview(review: RemovalView): void {
  useRemovals.setState((state) => ({
    reviews: new Map(state.reviews).set(review.walletId, review),
  }));
}

function setChecking(id: string, on: boolean): void {
  useRemovals.setState((state) => {
    const checking = new Set(state.checking);
    if (on) {
      checking.add(id);
    } else {
      checking.delete(id);
    }
    return { checking };
  });
}

/** What blocks each wallet, without reading any network: cheap, so the panel asks often. */
export async function loadRemovals(): Promise<void> {
  const { wallets } = useRunner.getState();
  const reviews = await Promise.all(
    wallets.map((wallet) =>
      runnerFetch<RemovalView>(`/api/v1/wallets/${wallet.id}/removal`).catch(() => undefined),
    ),
  );
  // A check that arrived meanwhile stays, unless a rule now keeps the wallet anyway.
  useRemovals.setState((state) => ({
    reviews: new Map(
      reviews.flatMap((review) => {
        if (review === undefined) {
          return [];
        }
        const known = state.reviews.get(review.walletId);
        const kept =
          review.check === undefined && review.blockers.length === 0 && known?.check !== undefined;
        return [[review.walletId, kept ? known : review]];
      }),
    ),
  }));
}

/** Reads every network of the wallet's family: a few seconds. */
export async function checkRemoval(id: string): Promise<RemovalView> {
  setChecking(id, true);
  try {
    const review = await runnerFetch<RemovalView>(`/api/v1/wallets/${id}/removal/check`, {
      method: "POST",
    });
    setReview(review);
    return review;
  } finally {
    setChecking(id, false);
  }
}

/** Removes a wallet; the runner reads the networks again first. */
export async function archiveWallet(id: string): Promise<RemovalView & { removed: boolean }> {
  setChecking(id, true);
  try {
    const result = await runnerFetch<RemovalView & { removed: boolean }>(
      `/api/v1/wallets/${id}/archive`,
      { method: "POST" },
    );
    if (result.removed) {
      await refreshWallets();
    } else {
      setReview(result);
    }
    return result;
  } finally {
    setChecking(id, false);
  }
}

export async function restoreWallet(id: string): Promise<void> {
  await runnerFetch(`/api/v1/wallets/${id}/restore`, { method: "POST" });
  await refreshWallets();
}

/**
 * Closes a Solana wallet's empty token accounts on Devnet, their rent going to `rentTo`. The runner
 * asks for confirmation; the outcome arrives as a notice, and the wallet list refreshes.
 */
export async function closeTokenAccounts(id: string, rentTo: string): Promise<void> {
  await runnerFetch(`/api/v1/wallets/${id}/close-token-accounts`, {
    method: "POST",
    body: { chain: "solana-devnet", rentTo },
  });
}

/** Why the Remove button is off, when the panel already knows; undefined while it may work. */
export function whyKept(review: RemovalView | undefined, now: number): string | undefined {
  if (review === undefined) {
    return undefined;
  }
  if (review.blockers.length > 0) {
    return review.reason;
  }
  const check = review.check;
  if (check !== undefined && now - check.checkedAt < CHECK_TTL_MS && !review.removable) {
    return review.reason;
  }
  return undefined;
}
