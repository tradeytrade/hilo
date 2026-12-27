import { Lock, TriangleAlert } from "lucide-react";
import { useEffect, type ReactElement } from "react";
import { lockVaults, useRunner } from "../runner/runner-store";

const TITLE = "Hilo";

/**
 * The band across the top of the window whenever real money is within reach: in Mainnet mode, or
 * with the mainnet vault open (ADR-0028). The browser tab says it too, for when Hilo is behind.
 */
export function MainnetBand({ reason }: { readonly reason: string }): ReactElement {
  const open = useRunner((state) => state.mainnetKeystore?.state === "unlocked");
  const sendingLocked = useRunner((state) => state.mainnetSendingLocked);
  useEffect(() => {
    document.title = `● MAINNET · ${TITLE}`;
    return () => {
      document.title = TITLE;
    };
  }, []);
  return (
    <div
      role="region"
      aria-label="Mainnet"
      className="col-span-full flex min-w-0 items-center gap-2 bg-mainnet px-3.5 text-xs text-on-fill"
    >
      <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
      <strong className="shrink-0 tracking-wide">MAINNET · real money</strong>
      <span className="min-w-0 truncate">
        {reason}.{sendingLocked ? " Sending is locked in this version of Hilo." : ""}
      </span>
      <span className="flex-1" />
      {open && (
        <button
          type="button"
          title="Locks both vaults. Nothing signs until you unlock one."
          className="flex shrink-0 items-center gap-1 underline underline-offset-2"
          onClick={() => void lockVaults()}
        >
          <Lock className="size-3" aria-hidden="true" />
          Lock vaults
        </button>
      )}
    </div>
  );
}
