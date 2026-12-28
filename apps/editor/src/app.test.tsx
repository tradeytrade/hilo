import { GraphSchema } from "@hilo/graph";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "./app";
import { emptyGraph, useDocStore } from "./document/doc-store";
import { clearConsole } from "./run/run-store";
import { useRunner, type Connection } from "./runner/runner-store";
import { takePendingCode } from "./runner/session";
import { useUi } from "./ui-store";

/** Pretends to connect, the way the real runner store would. */
const connectAs = (connection: Connection) => (): Promise<Connection> => {
  useRunner.setState({ connection });
  return Promise.resolve(connection);
};

const offline = connectAs({ state: "offline", reason: "Runner is not reachable." });
const online = (mainnetEnabled: boolean) =>
  connectAs({ state: "connected", version: "0.4.0", mainnetEnabled });

describe("editor shell", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    clearConsole();
    useUi.setState({ mode: "simulation", cheatsheet: false, settings: false, quickAdd: undefined });
    useRunner.setState({ connection: { state: "checking" }, keystore: undefined, wallets: [] });
    useDocStore.getState().load(emptyGraph());
  });

  it("renders the main regions as labelled landmarks", () => {
    render(<App connect={offline} />);
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Block palette" })).toBeInTheDocument();
    expect(screen.getByRole("main", { name: "Canvas" })).toBeInTheDocument();
    expect(screen.getByRole("complementary", { name: "Inspector" })).toBeInTheDocument();
    expect(screen.getByRole("log")).toBeInTheDocument();
  });

  it("starts in simulation mode, with mainnet off until Settings turns it on", async () => {
    render(<App connect={online(false)} />);
    const modes = screen.getByRole("radiogroup", { name: "Execution mode" });
    expect(within(modes).getByRole("radio", { name: /Simulation/ })).toBeChecked();
    expect(await screen.findByText(/Runner online \(v0\.4\.0, mainnet off\)/)).toBeVisible();
    await userEvent.setup().click(within(modes).getByRole("radio", { name: /Mainnet/ }));
    expect(screen.getByRole("dialog", { name: "Settings" })).toBeVisible();
    expect(useUi.getState().mode).toBe("simulation");
  });

  it("switches to mainnet once the runner has it on", async () => {
    render(<App connect={online(true)} />);
    await screen.findByText(/mainnet on/);
    await userEvent.setup().click(screen.getByRole("radio", { name: /Mainnet/ }));
    expect(useUi.getState().mode).toBe("mainnet");
  });

  it("switches mode, logs it, and needs the runner outside simulation", async () => {
    const user = userEvent.setup();
    render(<App connect={offline} />);
    await user.click(screen.getByRole("radio", { name: /Testnet/ }));
    expect(screen.getByLabelText("Network: Base Sepolia")).toBeInTheDocument();
    expect(screen.getByText("Mode set to Testnet.")).toBeInTheDocument();
    const run = screen.getByRole("button", { name: "Run on Base Sepolia" });
    expect(run).toBeDisabled();
    expect(run).toHaveAttribute("title", expect.stringMatching(/empty|runner/));
    // One run button, for the selected mode: nothing here can simulate while Testnet is selected.
    expect(screen.queryByRole("button", { name: /Simulate/ })).toBeNull();
    await user.click(screen.getByRole("radio", { name: /Simulation/ }));
    expect(screen.getByRole("button", { name: "Simulate" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Run/ })).toBeNull();
  });

  it("lets the script be EVM or Solana; the mode picks the network", async () => {
    const user = userEvent.setup();
    render(<App connect={offline} />);
    await user.click(screen.getByRole("button", { name: "Network: Base" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Solana" }));
    expect(useDocStore.getState().doc.settings.chainDefault).toBe("solana-fork");
    await user.click(screen.getByRole("radio", { name: /Testnet/ }));
    expect(screen.getByLabelText("Network: Solana Devnet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Run on Solana Devnet" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByLabelText("Network: Base Sepolia")).toBeInTheDocument();
  });

  it("reports an offline runner in the console", async () => {
    render(<App connect={offline} />);
    expect(await screen.findByText("Runner is not reachable.")).toBeInTheDocument();
  });

  it("never shows a wallet's id on a block, even while the runner is offline", async () => {
    const id = "39467f54-bfa9-4c6e-9d6a-5b0f3c1e2a77";
    useDocStore.getState().load(
      GraphSchema.parse({
        ...emptyGraph(),
        nodes: [
          { id: "w", type: "wallet.select", position: { x: 0, y: 0 }, config: { walletId: id } },
        ],
      }),
    );
    render(<App connect={offline} />);
    expect(await screen.findByText("Runner wallet (offline)")).toBeInTheDocument();
    expect(screen.queryByText(id)).toBeNull();
  });

  it("asks for the runner link, and takes the one-time code from the address", async () => {
    const code = "ab".repeat(32);
    window.history.replaceState(null, "", `/#code=${code}`);
    render(<App connect={connectAs({ state: "needs-link" })} />);
    expect(takePendingCode()).toBe(code);
    expect(takePendingCode()).toBeUndefined();
    expect(window.location.hash).toBe("");
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Wallets" }));
    expect(screen.getByRole("textbox", { name: "Runner link" })).toBeVisible();
  });

  it("refuses an old token link, and says to use the newest link", async () => {
    window.history.replaceState(null, "", `/#token=${"ab".repeat(32)}`);
    render(<App connect={connectAs({ state: "needs-link" })} />);
    expect(window.location.hash).toBe("");
    expect(takePendingCode()).toBeUndefined();
    expect(await screen.findByText(/older version of the runner/)).toBeInTheDocument();
  });

  it("filters the palette and adds a block with the keyboard", async () => {
    const user = userEvent.setup();
    render(<App connect={offline} />);
    const palette = screen.getByRole("navigation", { name: "Block palette" });
    await user.type(within(palette).getByRole("searchbox"), "transfer");
    expect(within(palette).queryByRole("button", { name: "Branch" })).not.toBeInTheDocument();
    within(palette).getByRole("button", { name: "Transfer" }).focus();
    await user.keyboard("{Enter}");
    expect(useDocStore.getState().doc.nodes).toMatchObject([{ type: "action.transfer" }]);
  });

  it("shows the shortcuts with ? and edits the script name once per edit", async () => {
    const user = userEvent.setup();
    render(<App connect={offline} />);
    const name = screen.getByRole("textbox", { name: "Script name" });
    await user.clear(name);
    await user.type(name, "My script{Enter}");
    expect(useDocStore.getState().doc.name).toBe("My script");
    expect(useDocStore.temporal.getState().pastStates).toHaveLength(1);
    name.blur();
    await user.keyboard("?");
    expect(await screen.findByRole("dialog", { name: "Keyboard and mouse" })).toBeVisible();
  });
});
