import type { NetworkVersion } from "@hilo/graph";
import type { ReactElement } from "react";

const GROUPS: readonly (readonly [NetworkVersion, string])[] = [
  ["fork", "Local forks"],
  ["testnet", "Testnets"],
  ["mainnet", "Mainnets"],
];

interface Chain {
  readonly key: string;
  readonly name: string;
  readonly network: NetworkVersion;
}

/** The options of a network select: forks, testnets and mainnets apart. */
export function NetworkOptions({ chains }: { readonly chains: readonly Chain[] }): ReactElement {
  return (
    <>
      {GROUPS.map(([version, label]) => {
        const group = chains.filter((chain) => chain.network === version);
        return group.length === 0 ? null : (
          <optgroup key={version} label={label}>
            {group.map((chain) => (
              <option key={chain.key} value={chain.key}>
                {chain.name}
              </option>
            ))}
          </optgroup>
        );
      })}
    </>
  );
}
