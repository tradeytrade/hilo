import { networkOfChain, vaultOfChain } from "@hilo/graph";
import type { ReactElement } from "react";
import { mainnetTag } from "../run/run-place";

/** "Base · MAINNET", white on red. Nothing on forks and testnets, where the mode already says it. */
export function MainnetTag({ chain }: { readonly chain: string }): ReactElement | null {
  const network = networkOfChain(chain);
  if (vaultOfChain(chain) !== "mainnet" || network === undefined) {
    return null;
  }
  return (
    <span className="shrink-0 rounded-sm bg-mainnet px-1.5 font-sans text-[11px] font-semibold text-on-fill">
      {mainnetTag(network.key)}
    </span>
  );
}
