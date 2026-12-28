import { Button } from "@hilo/ui";
import { OctagonX, RotateCcw } from "lucide-react";
import { Popover } from "radix-ui";
import { useState, type ReactElement } from "react";
import { passwordOf, useGuardVault } from "../runner/vault-names";
import { log } from "../run/run-store";
import { pressKillSwitch, resetKillSwitch, useRunner } from "../runner/runner-store";

const PRESS_HINT =
  "Stop everything in the runner now: every run, every pending signature and every schedule. " +
  "Resetting it needs the vault password.";

/**
 * The kill switch (R10). One click stops everything, with no question asked: in an emergency a
 * dialog is in the way. Turning it off again needs the vault password, which the runner checks.
 */
export function KillSwitch(): ReactElement | null {
  const connected = useRunner((state) => state.connection.state === "connected");
  const state = useRunner((state) => state.killSwitch);
  const [busy, setBusy] = useState(false);
  if (!connected || state === undefined) {
    return null;
  }
  if (state.on) {
    return <ResetKillSwitch reason={state.reason} />;
  }
  return (
    <Button
      className="border-danger! text-danger! hover:bg-cat-safety-fill! hover:text-on-fill!"
      title={PRESS_HINT}
      disabled={busy}
      onClick={() => {
        setBusy(true);
        pressKillSwitch()
          .catch((error: unknown) => {
            log({
              tone: "error",
              text: `The kill switch did not respond: ${error instanceof Error ? error.message : String(error)}. Stop the runner (Ctrl+C in its terminal) to stop everything.`,
            });
          })
          .finally(() => {
            setBusy(false);
          });
      }}
    >
      <OctagonX className="size-3.5" aria-hidden="true" />
      <span className="max-[1300px]:sr-only group-has-data-auto-signing:max-[1340px]:sr-only">
        Kill switch
      </span>
    </Button>
  );
}

function ResetKillSwitch({ reason }: { readonly reason: string | undefined }): ReactElement {
  const guard = useGuardVault();
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <Button
          className="border-danger! bg-cat-safety-fill! font-semibold text-on-fill!"
          title={`${reason ?? "The kill switch is on."} Nothing runs or signs until you reset it.`}
        >
          <OctagonX className="size-3.5" aria-hidden="true" />
          Kill switch on
        </Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          aria-label="Reset the kill switch"
          className="z-50 w-80 rounded-lg border border-line-strong bg-panel p-4 shadow-window"
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setBusy(true);
              setProblem(undefined);
              resetKillSwitch(password)
                .catch((error: unknown) => {
                  setProblem(error instanceof Error ? error.message : String(error));
                })
                .finally(() => {
                  setPassword("");
                  setBusy(false);
                });
            }}
          >
            <p className="mb-1 font-semibold">The kill switch is on</p>
            <p className="mb-3 text-muted">
              {reason ?? "It was pressed."} No run starts and nothing is signed. Paused schedules
              stay paused until you resume them.
            </p>
            <label className="mb-3 block">
              <span className="mb-1 block text-muted">{passwordOf(guard)}</span>
              <input
                type="password"
                autoComplete="current-password"
                autoFocus
                value={password}
                onChange={(event) => {
                  setPassword(event.target.value);
                }}
                className="h-8 w-full rounded-md border border-line bg-field px-2"
              />
            </label>
            {problem === undefined ? null : (
              <p role="alert" className="mb-3 text-danger">
                {problem}
              </p>
            )}
            <Button
              type="submit"
              disabled={busy || password === ""}
              className="w-full justify-center"
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
              Reset the kill switch
            </Button>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
