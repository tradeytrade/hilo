import type { NetworkKey } from "@hilo/graph";
import type { ReactElement } from "react";
import arbitrum from "./logos/arbitrum.svg";
import base from "./logos/base.svg";
import bnb from "./logos/bnb.svg";
import ethereum from "./logos/ethereum.svg";
import optimism from "./logos/optimism.svg";
import polygon from "./logos/polygon.svg";
import solana from "./logos/solana.svg";

/** Each network's own logo (sources in logos/README.md). */
const LOGOS: Readonly<Record<NetworkKey, string>> = {
  base,
  arbitrum,
  optimism,
  polygon,
  bnb,
  ethereum,
  solana,
};

/** A network's logo. Decorative: the network's name is always written next to it. */
export function NetworkIcon({ network }: { readonly network: NetworkKey }): ReactElement {
  return <img src={LOGOS[network]} alt="" className="size-4 shrink-0 object-contain" />;
}
