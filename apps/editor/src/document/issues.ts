import {
  moveToChain,
  networkOfChain,
  validateGraph,
  versionOf,
  type ChainFamily,
  type Graph,
  type GraphIssue,
  type VaultKind,
} from "@hilo/graph";
import { nodeRegistry } from "@hilo/nodes";
import { create } from "zustand";
import { useRunStore } from "../run/run-store";
import { useRunner } from "../runner/runner-store";
import { useUi } from "../ui-store";
import { useDocStore } from "./doc-store";

interface IssueState {
  readonly issues: readonly GraphIssue[];
  readonly byNode: ReadonlyMap<string, readonly GraphIssue[]>;
  readonly hasErrors: boolean;
}

/** The family of any wallet the editor shows: the runner's, or the simulated ones. */
function walletFamily(id: string): ChainFamily | undefined {
  const { wallets, archivedWallets } = useRunner.getState();
  return [...wallets, ...archivedWallets, ...useRunStore.getState().wallets].find(
    (wallet) => wallet.id === id,
  )?.family;
}

/** The label of a wallet removed from Hilo, so blocks that still name it say so (ADR-0025). */
function archivedWallet(id: string): string | undefined {
  return useRunner.getState().archivedWallets.find((wallet) => wallet.id === id)?.label;
}

/**
 * A wallet no list has, once the runner's lists were read: after the vault reset, or from another
 * vault. Offline, or before the lists arrive, nothing is reported.
 */
function unknownWallet(id: string): boolean {
  const { walletsKnown, connection } = useRunner.getState();
  return walletsKnown && connection.state === "connected" && walletFamily(id) === undefined;
}

/** The vault a wallet comes from; simulated wallets come from none. */
function walletVault(id: string): VaultKind | undefined {
  const { wallets, archivedWallets } = useRunner.getState();
  return [...wallets, ...archivedWallets].find((wallet) => wallet.id === id)?.vault;
}

/**
 * The problems of a script, with the wallets the editor knows. A simulation signs nothing, so it
 * takes the wallets of both vaults.
 */
export function issuesOf(doc: Graph): GraphIssue[] {
  return validateGraph(doc, nodeRegistry, {
    walletFamily,
    archivedWallet,
    unknownWallet,
    ...(useUi.getState().mode === "simulation" ? {} : { walletVault }),
  });
}

/**
 * The script as Mainnet mode would run it: some blocks are off there, and only mainnet wallets
 * work. In every other mode the script is checked on the chain it is kept with.
 */
function asShown(doc: Graph): Graph {
  if (useUi.getState().mode !== "mainnet") {
    return doc;
  }
  const network = networkOfChain(doc.settings.chainDefault);
  const chain = network === undefined ? undefined : versionOf(network.key, "mainnet");
  return chain === undefined ? doc : moveToChain(doc, nodeRegistry, chain);
}

function evaluate(doc: Graph, previous: IssueState): IssueState {
  const issues = issuesOf(asShown(doc));
  const byNode = new Map<string, readonly GraphIssue[]>();
  for (const issue of issues) {
    if (issue.nodeId !== undefined) {
      byNode.set(issue.nodeId, [...(byNode.get(issue.nodeId) ?? []), issue]);
    }
  }
  // Keep unchanged lists identical, so only blocks whose issues changed re-render.
  for (const [id, list] of byNode) {
    const old = previous.byNode.get(id);
    if (old !== undefined && JSON.stringify(old) === JSON.stringify(list)) {
      byNode.set(id, old);
    }
  }
  return { issues, byNode, hasErrors: issues.some((issue) => issue.severity === "error") };
}

const EMPTY: IssueState = { issues: [], byNode: new Map(), hasErrors: false };

export const useIssues = create<IssueState>(() => evaluate(useDocStore.getState().doc, EMPTY));

let pending: ReturnType<typeof setTimeout> | undefined;

/** Validates soon after each edit. Returns a function that stops it. */
export function watchIssues(delayMs = 80): () => void {
  useIssues.setState((state) => evaluate(useDocStore.getState().doc, state));
  const soon = (): void => {
    clearTimeout(pending);
    pending = setTimeout(() => {
      useIssues.setState((previous) => evaluate(useDocStore.getState().doc, previous));
    }, delayMs);
  };
  const stops = [
    useDocStore.subscribe((state, before) => {
      if (state.doc !== before.doc) {
        soon();
      }
    }),
    useUi.subscribe((state, before) => {
      if (state.mode !== before.mode) {
        soon();
      }
    }),
    useRunner.subscribe((state, before) => {
      if (
        state.wallets !== before.wallets ||
        state.archivedWallets !== before.archivedWallets ||
        state.walletsKnown !== before.walletsKnown ||
        state.connection.state !== before.connection.state
      ) {
        soon();
      }
    }),
  ];
  return () => {
    clearTimeout(pending);
    stops.forEach((stop) => {
      stop();
    });
  };
}

/** Validates right now, e.g. just before a run. */
export function validateNow(): IssueState {
  clearTimeout(pending);
  const next = evaluate(useDocStore.getState().doc, useIssues.getState());
  useIssues.setState(next);
  return next;
}
