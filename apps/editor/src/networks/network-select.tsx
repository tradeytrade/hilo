import { NETWORKS, findNetwork, versionOf, type NetworkKey } from "@hilo/graph";
import { clsx } from "clsx";
import { Check, ChevronDown } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useEffect, type ReactElement } from "react";
import { useDocStore } from "../document/doc-store";
import { isNotRunning, refreshRunningForks, useRunner } from "../runner/runner-store";
import { runPlace } from "../run/run-place";
import { MODE_INFO, networkProblem, placeName } from "../shell/modes";
import { useUi } from "../ui-store";
import { NetworkIcon } from "./network-icon";
import { scriptNetwork } from "./script-network";

const CHECK_MS = 15_000;

/** Asks the runner which forks run while that matters: in Fork mode, with the tab visible. */
function useRunningForks(active: boolean): void {
  useEffect(() => {
    if (!active) {
      return undefined;
    }
    const check = (): void => {
      if (document.visibilityState === "visible") {
        void refreshRunningForks();
      }
    };
    check();
    const timer = setInterval(check, CHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [active]);
}

function startCommand(network: NetworkKey): string {
  return network === "solana" ? "pnpm start --solana" : `pnpm fork ${network}`;
}

/**
 * The script's network. The mode beside it picks the version: "Arbitrum fork" in Fork, "Arbitrum
 * Sepolia" in Testnet. Choosing another one moves the script, its coin and its stablecoin as one
 * undo step (ADR-0024).
 */
export function NetworkSelect(): ReactElement {
  const mode = useUi((state) => state.mode);
  const current = useDocStore((state) => scriptNetwork(state.doc));
  const setNetwork = useDocStore((state) => state.setNetwork);
  const running = useRunner((state) => state.runningForks);
  const chains = useRunner((state) => state.chains);
  const connected = useRunner((state) => state.connection.state === "connected");
  useRunningForks(mode === "fork" && connected);

  /** What to know before choosing a network in this mode, if anything. */
  const noteOn = (network: NetworkKey): string | undefined =>
    networkProblem(mode, network, chains) ??
    (mode === "fork" && connected && isNotRunning(running, versionOf(network, "fork"))
      ? `Not running. Start it with ${startCommand(network)}`
      : undefined);
  const name = placeName(mode, current);
  const note = noteOn(current);

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={`Network: ${name}`}
          title={note ?? `This script is on ${name}. Click to choose another network.`}
          className={clsx(
            "flex shrink-0 items-center gap-1.5 rounded-full border border-current bg-chrome py-0.5 pr-1.5 pl-2 text-xs whitespace-nowrap",
            MODE_INFO[mode].text,
            mode === "mainnet" && "font-semibold",
          )}
        >
          <NetworkIcon network={current} />
          <span>{mode === "simulation" ? name : runPlace(mode, current).short}</span>
          {note !== undefined && (
            <span className="size-1.5 shrink-0 rounded-full bg-warn" aria-hidden="true" />
          )}
          <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          sideOffset={4}
          className="z-50 max-h-[calc(100vh-64px)] min-w-60 overflow-y-auto rounded-lg border border-line-strong bg-panel p-1 text-[13px] text-ink shadow-window"
        >
          <DropdownMenu.RadioGroup
            value={current}
            onValueChange={(value) => {
              const network = findNetwork(value);
              if (network !== undefined) {
                setNetwork(network.key);
              }
            }}
          >
            {NETWORKS.map(({ key }) => (
              <DropdownMenu.RadioItem
                key={key}
                value={key}
                disabled={networkProblem(mode, key, chains) !== undefined}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 outline-none data-[disabled]:cursor-not-allowed data-[disabled]:text-muted data-[highlighted]:bg-line"
              >
                <NetworkIcon network={key} />
                <span className="max-w-72 min-w-0 flex-1">
                  <span className="block">{placeName(mode, key)}</span>
                  {noteOn(key) !== undefined && (
                    <span className="block text-xs text-muted">{noteOn(key)}</span>
                  )}
                </span>
                <DropdownMenu.ItemIndicator>
                  <Check className="size-3.5" aria-hidden="true" />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
