import { EXECUTION_MODES, type ExecutionMode } from "@hilo/engine";
import { Button } from "@hilo/ui";
import { clsx } from "clsx";
import { FlaskConical, Lock, Play, Redo2, Save, Settings, Square, Undo2 } from "lucide-react";
import { ToggleGroup } from "radix-ui";
import type { ReactElement } from "react";
import { TextField } from "../canvas/values/text-field";
import { useDocStore, redo, undo } from "../document/doc-store";
import { useIssues } from "../document/issues";
import { saveNow, useSession, type SaveState } from "../persistence/script-session";
import { NetworkSelect } from "../networks/network-select";
import { scriptNetwork } from "../networks/script-network";
import { runPlace } from "../run/run-place";
import { useRunStore } from "../run/run-store";
import { lockVaults, useRunner } from "../runner/runner-store";
import { useUi } from "../ui-store";
import { AutoSigningBadge } from "./auto-signing/auto-signing-badge";
import { KillSwitch } from "./kill-switch";
import { Logo } from "./logo";
import { MODE_INFO, networkAnswer } from "./modes";
import { ScriptMenu } from "./script-menu";

export interface TopBarProps {
  /**
   * Runs in the selected mode, and only there. There is one run button on purpose: a second one
   * that always simulated sat next to it and ran in the browser while Testnet was selected.
   */
  readonly onRun: () => void;
  readonly onStop: () => void;
}

const SAVE_TEXT: Record<SaveState, string> = {
  saved: "Saved",
  unsaved: "Unsaved changes",
  saving: "Saving…",
  failed: "Not saved",
};

function isExecutionMode(value: string): value is ExecutionMode {
  return (EXECUTION_MODES as readonly string[]).includes(value);
}

/** Why the script cannot run now, or undefined. */
function useBlockedReason(): string | undefined {
  const empty = useDocStore((state) => state.doc.nodes.length === 0);
  const issues = useIssues((state) => state.issues);
  const running = useRunStore((state) => state.running);
  if (running) {
    return "A run is in progress.";
  }
  if (empty) {
    return "The script is empty. Add blocks to the canvas first.";
  }
  const errors = issues.filter((issue) => issue.severity === "error");
  return errors.length === 0
    ? undefined
    : `Fix ${errors.length === 1 ? "1 error" : `${String(errors.length)} errors`} first: ${errors[0]?.message ?? ""}`;
}

function UndoRedo(): ReactElement {
  return (
    <div className="flex">
      <Button
        variant="ghost"
        className="px-2"
        aria-label="Undo"
        title="Undo (Ctrl+Z)"
        onClick={undo}
      >
        <Undo2 className="size-3.5" aria-hidden="true" />
      </Button>
      <Button
        variant="ghost"
        className="px-2"
        aria-label="Redo"
        title="Redo (Ctrl+Shift+Z)"
        onClick={redo}
      >
        <Redo2 className="size-3.5" aria-hidden="true" />
      </Button>
    </div>
  );
}

/** Closes the mainnet vault at once, from wherever you are. It also closes itself after a while. */
function LockButton(): ReactElement | null {
  const open = useRunner((state) => state.mainnetKeystore?.state === "unlocked");
  return open ? (
    <Button
      className="border-mainnet!"
      title="Lock the vaults"
      aria-label="Lock vaults"
      onClick={() => void lockVaults()}
    >
      <Lock className="size-3.5" aria-hidden="true" />
      <span className="max-[1500px]:sr-only group-has-data-auto-signing:max-[1900px]:sr-only">
        Lock
      </span>
    </Button>
  ) : null;
}

export function TopBar({ onRun, onStop }: TopBarProps): ReactElement {
  const mode = useUi((state) => state.mode);
  const name = useDocStore((state) => state.doc.name);
  const rename = useDocStore((state) => state.rename);
  const saveState = useSession((state) => state.saveState);
  const running = useRunStore((state) => state.running);
  const storage = useSession((state) => state.storage);
  const connected = useRunner((state) => state.connection.state === "connected");
  const killed = useRunner((state) => state.killSwitch?.on === true);
  const blocked = useBlockedReason();
  const network = useDocStore((state) => scriptNetwork(state.doc));
  const place = runPlace(mode, network);
  const chains = useRunner((state) => state.chains);
  const missing = networkAnswer(mode, network, chains);
  const runBlocked =
    blocked ??
    missing ??
    (mode === "simulation"
      ? undefined
      : !connected
        ? `${MODE_INFO[mode].label} runs happen in the runner. Connect to it first (see Wallets).`
        : killed
          ? "The kill switch is on: nothing runs in the runner until you reset it."
          : undefined);

  return (
    <header className="group col-span-full flex min-w-0 items-center gap-2.5 border-b border-line bg-chrome px-3.5 max-[1100px]:gap-1.5 max-[1100px]:px-2">
      <Logo />
      <ScriptMenu />
      <div className="w-40 min-w-20 shrink">
        <TextField
          label="Script name"
          value={name}
          onCommit={(text) => {
            if (text.trim() === "") {
              return "Give the script a name.";
            }
            rename(text);
            return undefined;
          }}
        />
      </div>
      <UndoRedo />

      <ToggleGroup.Root
        type="single"
        value={mode}
        onValueChange={(value) => {
          // Radix sends "" when the active item is clicked again; keep the current mode.
          if (isExecutionMode(value)) {
            useUi.setState({ mode: value });
          }
        }}
        aria-label="Execution mode"
        className="flex shrink-0 rounded-md bg-panel-2 p-0.5"
      >
        {EXECUTION_MODES.map((m) => {
          const info = MODE_INFO[m];
          return (
            <ToggleGroup.Item
              key={m}
              value={m}
              title={`${info.label} mode`}
              className={clsx(
                "flex items-center gap-1.5 rounded-[5px] px-2 py-1 text-muted whitespace-nowrap transition-colors",
                "hover:text-ink data-[state=on]:bg-line data-[state=on]:text-ink",
                m === "mainnet" &&
                  "data-[state=on]:bg-mainnet data-[state=on]:font-semibold data-[state=on]:text-on-fill",
              )}
            >
              <span className={clsx("size-2 rounded-full", info.dot)} aria-hidden="true" />
              {/* A narrow window keeps the colored dots; the name stays for screen readers. */}
              <span className="max-[1000px]:sr-only">{info.label}</span>
            </ToggleGroup.Item>
          );
        })}
      </ToggleGroup.Root>

      <NetworkSelect />

      <div className="min-w-0 flex-1" />

      <span
        role="status"
        aria-label="Save status"
        className={clsx(
          "text-xs whitespace-nowrap",
          // A small window has no room for good news, but always shows a failure.
          saveState === "failed"
            ? "text-danger"
            : "text-muted max-[1500px]:sr-only group-has-data-auto-signing:max-[1900px]:sr-only",
        )}
      >
        {SAVE_TEXT[saveState]}
        {saveState === "saved" && storage === "runner" ? " to runner" : ""}
      </span>
      <Button title="Save (Ctrl+S)" onClick={() => void saveNow()}>
        <Save className="size-3.5" aria-hidden="true" />
        <span className="max-[1400px]:sr-only group-has-data-auto-signing:max-[1900px]:sr-only">
          Save
        </span>
      </Button>
      <Button
        variant="primary"
        className={mode === "mainnet" ? "border-mainnet! bg-mainnet!" : ""}
        disabled={runBlocked !== undefined}
        aria-label={place.action}
        title={runBlocked ?? place.long}
        onClick={onRun}
      >
        {mode === "simulation" ? (
          <FlaskConical className="size-3.5" aria-hidden="true" />
        ) : (
          <Play className="size-3.5" aria-hidden="true" />
        )}
        {/* Where it runs stays in the button's name, and the network beside it stays in view. */}
        {mode === "simulation" ? (
          <span className="max-[1000px]:sr-only">{place.action}</span>
        ) : (
          <span>
            Run
            <span className="max-[1300px]:sr-only group-has-data-auto-signing:max-[1500px]:sr-only">
              {place.action.slice("Run".length)}
            </span>
          </span>
        )}
      </Button>
      <Button
        disabled={!running}
        title={running ? "Stop the run" : "No run in progress"}
        onClick={onStop}
      >
        <Square className="size-3.5" aria-hidden="true" />
        <span className="max-[1400px]:sr-only group-has-data-auto-signing:max-[1900px]:sr-only">
          Stop
        </span>
      </Button>
      <AutoSigningBadge />
      <LockButton />
      <KillSwitch />
      <Button
        variant="ghost"
        className="px-2"
        aria-label="Settings"
        title="Settings"
        onClick={() => {
          useUi.setState({ settings: true });
        }}
      >
        <Settings className="size-3.5" aria-hidden="true" />
      </Button>
    </header>
  );
}
