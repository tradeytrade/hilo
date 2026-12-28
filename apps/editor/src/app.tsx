import { ReactFlowProvider } from "@xyflow/react";
import { Tooltip } from "radix-ui";
import { useEffect, type ReactElement } from "react";
import { Canvas } from "./canvas/canvas";
import { selectedIds, watchDocument } from "./canvas/flow-store";
import { QuickAdd } from "./canvas/quick-add";
import { watchIssues } from "./document/issues";
import { useHotkeys } from "./hotkeys";
import { followScriptNetwork } from "./networks/follow-network";
import { saveToRunner, startSession } from "./persistence/script-session";
import { log } from "./run/run-store";
import { startRun, stopRun } from "./run/start-run";
import {
  connectRunner,
  disconnectRunner,
  onRunnerConnected,
  useRunner,
  type Connection,
} from "./runner/runner-store";
import { useMainnetReason } from "./runner/mainnet-reason";
import { OLD_LINK, takeCodeFromUrl } from "./runner/session";
import { Cheatsheet } from "./shell/cheatsheet";
import { ConfirmDialog } from "./shell/confirm-dialog";
import { ConsolePanel } from "./shell/console-panel";
import { Inspector } from "./shell/inspector";
import { MainnetBand } from "./shell/mainnet-band";
import { MAINNET_OFF_HINT, MODE_INFO } from "./shell/modes";
import { Palette } from "./shell/palette";
import { SettingsDialog } from "./shell/settings/settings-dialog";
import { TopBar } from "./shell/top-bar";
import { showNotice, useUi } from "./ui-store";
import { watchRunnerHistory } from "./run/runner-history";
import { watchScheduledRuns } from "./run/scheduled-runs";

export interface AppProps {
  /** Injected in tests; defaults to connecting to the real runner. */
  readonly connect?: () => Promise<Connection>;
}

function describeConnection(connection: Connection): void {
  if (connection.state === "connected") {
    log({
      tone: "ok",
      text: `Runner online (v${connection.version}, mainnet ${connection.mainnetEnabled ? "on" : "off"}).`,
    });
  } else if (connection.state === "offline") {
    log({ tone: "warn", text: connection.reason });
  } else if (connection.state === "needs-link") {
    log({
      tone: "warn",
      text:
        connection.reason ??
        "Connect to the runner: open the link it printed, or paste it in Wallets.",
    });
  }
}

function useRunnerConnection(connect: () => Promise<Connection>): void {
  useEffect(() => {
    if (takeCodeFromUrl() === "old") {
      log({ tone: "warn", text: OLD_LINK });
    }
    let active = true;
    const offConnected = onRunnerConnected(() => void saveToRunner());
    const offScheduled = watchScheduledRuns();
    const offHistory = watchRunnerHistory();
    void connect().then((connection) => {
      if (active) {
        describeConnection(connection);
      }
    });
    return () => {
      active = false;
      offConnected();
      offScheduled();
      offHistory();
      disconnectRunner();
    };
  }, [connect]);
}

/** Starts the stores that follow the document. */
function useDocument(): void {
  useEffect(() => {
    const stops = [watchDocument(), watchIssues(), followScriptNetwork()];
    let active = true;
    void startSession().then((stop) => {
      if (active) {
        stops.push(stop);
      } else {
        stop();
      }
    });
    const offMode = useUi.subscribe((state, before) => {
      if (state.mode !== before.mode) {
        log({ tone: "info", text: `Mode set to ${MODE_INFO[state.mode].label}.` });
      }
    });
    return () => {
      active = false;
      offMode();
      stops.forEach((stop) => {
        stop();
      });
    };
  }, []);
}

/** Runs the script in the selected mode (`startRun` reads it itself, so nothing can pass another). */
function run(): void {
  const [selected] = selectedIds();
  void startRun(selected).then((problem) => {
    if (problem !== undefined) {
      showNotice(problem);
    }
  });
}

/** Turning mainnet off, in any tab, takes the editor out of Mainnet mode. */
function useMainnetAllowed(): void {
  useEffect(
    () =>
      useRunner.subscribe(({ connection }) => {
        if (
          connection.state === "connected" &&
          !connection.mainnetEnabled &&
          useUi.getState().mode === "mainnet"
        ) {
          useUi.setState({ mode: "simulation" });
          log({ tone: "warn", text: MAINNET_OFF_HINT });
        }
      }),
    [],
  );
}

function Editor({ connect }: Required<AppProps>): ReactElement {
  const consoleHeight = useUi((state) => state.consoleHeight);
  const mainnetEnabled = useRunner(
    (state) => state.connection.state === "connected" && state.connection.mainnetEnabled,
  );
  useRunnerConnection(connect);
  useDocument();
  useHotkeys();
  useMainnetAllowed();
  const mainnetReason = useMainnetReason();
  return (
    <div
      className="grid h-full grid-cols-[220px_minmax(0,1fr)_280px] bg-panel max-[1000px]:grid-cols-[180px_minmax(0,1fr)_260px]"
      style={{
        gridTemplateRows: `${mainnetReason === undefined ? "" : "26px "}48px minmax(0, 1fr) ${String(consoleHeight)}px`,
      }}
    >
      {mainnetReason !== undefined && <MainnetBand reason={mainnetReason} />}
      <TopBar
        mainnetEnabled={mainnetEnabled}
        onRun={() => {
          run();
        }}
        onStop={stopRun}
      />
      <Palette />
      <Canvas />
      <Inspector />
      <ConsolePanel />
      <QuickAdd />
      <Cheatsheet />
      <SettingsDialog />
      <ConfirmDialog />
    </div>
  );
}

export function App({ connect = connectRunner }: AppProps): ReactElement {
  return (
    <Tooltip.Provider delayDuration={200}>
      <ReactFlowProvider>
        <Editor connect={connect} />
      </ReactFlowProvider>
    </Tooltip.Provider>
  );
}
