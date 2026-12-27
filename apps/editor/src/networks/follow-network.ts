import { versionOf } from "@hilo/graph";
import { useDocStore } from "../document/doc-store";
import { setBalanceChain } from "../runner/runner-store";
import { useUi } from "../ui-store";
import { homeChain, scriptNetwork } from "./script-network";

/** Where the script on screen runs, for the wallets panel: simulations show the fork's balances. */
function chainOnScreen(): string {
  const { mode } = useUi.getState();
  const network = scriptNetwork(useDocStore.getState().doc);
  return (mode === "simulation" ? undefined : versionOf(network, mode)) ?? homeChain(network);
}

/**
 * Keeps the wallets panel on the script's network, in the selected mode. Another one chosen by hand
 * stays until the script's network or the mode changes. Returns a function that stops it.
 */
export function followScriptNetwork(): () => void {
  let last = chainOnScreen();
  setBalanceChain(last);
  const check = (): void => {
    const next = chainOnScreen();
    if (next !== last) {
      last = next;
      setBalanceChain(next);
    }
  };
  const stops = [useDocStore.subscribe(check), useUi.subscribe(check)];
  return () => {
    stops.forEach((stop) => {
      stop();
    });
  };
}
