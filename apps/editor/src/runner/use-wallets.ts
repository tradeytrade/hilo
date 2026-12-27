import type { ExecutionMode } from "@hilo/engine";
import { decodeValue, type ChainFamily, type VaultKind, type WalletRef } from "@hilo/graph";
import { useMemo } from "react";
import { useDocStore } from "../document/doc-store";
import { scriptFamily } from "../document/script-family";
import { useRunStore } from "../run/run-store";
import { useUi } from "../ui-store";
import { useRunner } from "./runner-store";

interface KnownWallet {
  readonly id: string;
  readonly family: ChainFamily;
  readonly label: string;
  readonly address: string;
}

/** A wallet as blocks use it: its address is checked against its family. */
export function walletRefOf({ id, family, label, address }: KnownWallet): WalletRef {
  const decoded = decodeValue("wallet", { family, id, label, address });
  if (!decoded.ok || decoded.typed.type !== "wallet") {
    throw new Error(`${label} has an address Hilo cannot read.`);
  }
  return decoded.typed.value;
}

/**
 * Whether a mode's blocks can use a wallet: Mainnet takes the mainnet vault's, forks and testnets the
 * development vault's, and a simulation, which signs nothing, takes both (ADR-0028).
 */
function offeredIn(mode: ExecutionMode, vault: VaultKind | undefined): boolean {
  return mode === "simulation" || (vault === "mainnet") === (mode === "mainnet");
}

/**
 * The wallet a new block starts with: the first one it could pick, or "" when there is none, so the
 * block asks for one. A simulation starts with a development wallet if there is one.
 */
export function firstScriptWallet(): string {
  const { wallets, connection } = useRunner.getState();
  const { mode } = useUi.getState();
  const family = scriptFamily(useDocStore.getState().doc);
  if (connection.state !== "connected" || wallets.length === 0) {
    const simulated = useRunStore.getState().wallets;
    return simulated.find((wallet) => wallet.family === family)?.id ?? "";
  }
  const offered = wallets.filter(
    (wallet) => wallet.family === family && offeredIn(mode, wallet.vault),
  );
  const first = offered.find(({ vault }) => vault !== "mainnet") ?? offered[0];
  return first?.id ?? "";
}

/** Every wallet: the runner's when connected, otherwise the simulated ones. */
export function useWallets(): readonly WalletRef[] {
  const runnerWallets = useRunner((state) => state.wallets);
  const connected = useRunner((state) => state.connection.state === "connected");
  const simulated = useRunStore((state) => state.wallets);
  return useMemo(
    () => (connected && runnerWallets.length > 0 ? runnerWallets : simulated).map(walletRefOf),
    [connected, runnerWallets, simulated],
  );
}

/** The IDs of the mainnet vault's wallets, removed ones included. */
function useMainnetIds(): ReadonlySet<string> {
  const wallets = useRunner((state) => state.wallets);
  const archived = useRunner((state) => state.archivedWallets);
  return useMemo(
    () =>
      new Set(
        [...wallets, ...archived].filter(({ vault }) => vault === "mainnet").map(({ id }) => id),
      ),
    [wallets, archived],
  );
}

/** How a wallet is named in a list: one that holds real money says so, everywhere. */
export function useWalletLabel(): (wallet: Pick<WalletRef, "id" | "label">) => string {
  const mainnet = useMainnetIds();
  return ({ id, label }) => (mainnet.has(id) ? `${label} · mainnet` : label);
}

/**
 * Names a wallet a block holds but cannot pick: removed, of another network or vault, or not in
 * Hilo. The name is complete: it needs no `useWalletLabel`.
 */
export function useWalletNames(): (id: string) => string {
  const wallets = useWallets();
  const archived = useRunner((state) => state.archivedWallets);
  const connected = useRunner((state) => state.connection.state === "connected");
  const labelOf = useWalletLabel();
  return (id) => {
    const wallet = wallets.find((known) => known.id === id);
    if (wallet !== undefined) {
      return labelOf(wallet);
    }
    const removed = archived.find((known) => known.id === id);
    if (removed !== undefined) {
      return `${labelOf(removed)} (removed)`;
    }
    return connected ? "Unknown wallet" : "Runner wallet (offline)";
  };
}

/** The wallets of the selected mode, of every family (`offeredIn`). */
export function useModeWallets(): readonly WalletRef[] {
  const wallets = useWallets();
  const mainnet = useMainnetIds();
  const mode = useUi((state) => state.mode);
  return useMemo(
    () => wallets.filter(({ id }) => offeredIn(mode, mainnet.has(id) ? "mainnet" : "development")),
    [wallets, mainnet, mode],
  );
}

/** The wallets blocks of the open script can pick from: those of its family and its mode. */
export function useScriptWallets(): readonly WalletRef[] {
  const wallets = useModeWallets();
  const family = useDocStore((state) => scriptFamily(state.doc));
  return useMemo(
    () => wallets.filter((wallet) => (wallet.family ?? "evm") === family),
    [wallets, family],
  );
}
