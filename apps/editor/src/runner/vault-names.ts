import type { VaultKind } from "@hilo/graph";
import { useRunner } from "./runner-store";

/** What a password field asks for: with two vaults, always say which one. */
export function passwordOf(kind: VaultKind): string {
  return kind === "mainnet" ? "Mainnet vault password" : "Vault password";
}

/**
 * The vault whose password guards what covers both, such as the kill switch: the mainnet one once
 * it exists. The runner decides the same way.
 */
export function useGuardVault(): VaultKind {
  return useRunner((state) =>
    state.mainnetKeystore === undefined || state.mainnetKeystore.state === "none"
      ? "development"
      : "mainnet",
  );
}
