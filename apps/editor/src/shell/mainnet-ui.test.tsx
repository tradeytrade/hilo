import { GraphSchema, type Graph } from "@hilo/graph";
import { act, render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../app";
import { useDocStore } from "../document/doc-store";
import { validateNow } from "../document/issues";
import { NetworkSelect } from "../networks/network-select";
import { addRunnerRuns, log, useRunStore } from "../run/run-store";
import { startRun } from "../run/start-run";
import { mainnetVault, useRunner, vault, type Connection } from "../runner/runner-store";
import type { KeystoreStatus, RunnerChain, RunnerWallet } from "../runner/types";
import { useScriptWallets, useWalletLabel } from "../runner/use-wallets";
import { useUi } from "../ui-store";
import { ConsolePanel } from "./console-panel";
import { HistoryTab } from "./history-tab";
import { MAINNET_LOCKED_HINT } from "./modes";
import { MainnetTag } from "./place-tag";
import { WalletsTab } from "./wallets-tab";

const NEEDS = "Base on mainnet needs BASE_RPC_URL in .env: a provider's URL with your own key.";
const chain = (
  key: string,
  name: string,
  network: RunnerChain["network"],
  needs: string | null = null,
): RunnerChain => ({ key, name, network, family: "evm", addressUrl: null, faucetUrl: null, needs });
const CHAINS = [
  chain("anvil-base-fork", "Base fork", "fork"),
  chain("base", "Base", "mainnet", NEEDS),
  chain("arbitrum", "Arbitrum One", "mainnet"),
];
const status = (
  kind: KeystoreStatus["kind"],
  state: KeystoreStatus["state"],
  backupVerified = true,
): KeystoreStatus => ({ kind, state, backupVerified, autoLockMinutes: 15 });
const wallet = (id: string, kind: RunnerWallet["vault"], digit: string): RunnerWallet => ({
  id,
  vault: kind,
  family: "evm",
  index: 0,
  address: `0x${digit.repeat(40)}`,
  label: "Main",
});
const CONNECTED: Connection = { state: "connected", version: "1", mainnetEnabled: true };

function script(walletId: string): Graph {
  return GraphSchema.parse({
    schemaVersion: 1,
    id: "scr_main",
    name: "Real",
    settings: { chainDefault: "anvil-base-fork" },
    nodes: [
      { id: "start", type: "trigger.onRun", position: { x: 0, y: 0 } },
      { id: "wallet", type: "wallet.select", position: { x: 0, y: 200 }, config: { walletId } },
      { id: "make", type: "token.create", position: { x: 300, y: 0 } },
    ],
    edges: [{ id: "e", from: { node: "start", pin: "exec" }, to: { node: "make", pin: "exec" } }],
  });
}

describe("mainnet can never pass for a test network", () => {
  beforeEach(() => {
    // Every list the panels read, empty.
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            approvals: [],
            limits: [],
            wallets: [],
            balances: [],
            transactions: [],
          }),
        ),
      ),
    );
    useUi.setState({ mode: "simulation" });
    useRunStore.setState({ lines: [], history: [], running: false });
    useRunner.setState({
      connection: CONNECTED,
      chains: CHAINS,
      balanceChain: "anvil-base-fork",
      keystore: status("development", "unlocked"),
      mainnetKeystore: status("mainnet", "locked"),
      mainnetSendingLocked: true,
      wallets: [wallet("dev", "development", "a"), wallet("real", "mainnet", "b")],
      walletsKnown: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useUi.setState({ mode: "simulation" });
    useRunner.setState({ mainnetKeystore: undefined, wallets: [], walletsKnown: false });
  });

  it("shows the band and marks the tab in Mainnet mode, or with the mainnet vault open", () => {
    render(<App connect={() => Promise.resolve(CONNECTED)} />);
    const band = (): HTMLElement | null => screen.queryByRole("region", { name: "Mainnet" });
    expect(band()).toBeNull();
    expect(document.title).not.toMatch(/MAINNET/);
    act(() => {
      useUi.setState({ mode: "mainnet" });
    });
    expect(band()).toHaveTextContent("MAINNET · real money");
    expect(band()).toHaveTextContent("Sending is locked in this version of Hilo.");
    expect(document.title).toBe("● MAINNET · Hilo");
    // A test mode with the mainnet vault open still has real money within reach.
    act(() => {
      useUi.setState({ mode: "fork" });
      useRunner.setState({ mainnetKeystore: status("mainnet", "unlocked") });
    });
    expect(band()).toHaveTextContent("The mainnet vault is unlocked");
    expect(
      within(band() ?? document.body).getByRole("button", { name: "Lock vaults" }),
    ).toBeVisible();
    act(() => {
      useRunner.setState({ mainnetKeystore: status("mainnet", "locked") });
    });
    expect(band()).toBeNull();
    expect(document.title).toBe("Hilo");
  });

  it("leaves Mainnet mode when the runner no longer allows it", () => {
    render(<App connect={() => Promise.resolve(CONNECTED)} />);
    act(() => {
      useUi.setState({ mode: "mainnet" });
      useRunner.setState({ connection: { ...CONNECTED, mainnetEnabled: false } });
    });
    expect(useUi.getState().mode).toBe("simulation");
  });

  it("names mainnet on console lines, runs and transactions", () => {
    addRunnerRuns([
      {
        id: "r1",
        scriptId: "s",
        scriptName: "Real",
        mode: "mainnet",
        chain: "base",
        triggerId: "start",
        steps: 1,
        status: "succeeded",
        startedAt: 0,
      },
    ]);
    log({ tone: "ok", text: "Sent." }, "mainnet", "base");
    const { container } = render(
      <>
        <ConsolePanel />
        <HistoryTab />
        <MainnetTag chain="base" />
        <MainnetTag chain="base-sepolia" />
      </>,
    );
    expect(screen.getByRole("log")).toHaveTextContent("[Base · MAINNET] Sent.");
    expect(screen.getByRole("list", { name: "Runs" })).toHaveTextContent("Base · MAINNET");
    expect(container.querySelectorAll(".bg-mainnet")).toHaveLength(2);
  });

  it("says what a network still needs in .env, and does not offer it", async () => {
    useUi.setState({ mode: "mainnet" });
    useDocStore.getState().load(script("real"));
    render(<NetworkSelect />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Network: Base mainnet" }));
    const base = screen.getByRole("menuitemradio", { name: /Base mainnet/ });
    expect(base).toHaveTextContent("needs BASE_RPC_URL in .env");
    expect(base).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("menuitemradio", { name: "Arbitrum mainnet" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("offers each mode only its own vault's wallets, and names mainnet ones", () => {
    useDocStore.getState().load(script("real"));
    const { result } = renderHook(() => ({ wallets: useScriptWallets(), label: useWalletLabel() }));
    const offered = (): string[] => result.current.wallets.map(({ id }) => id);
    expect(offered()).toEqual(["dev", "real"]);
    act(() => {
      useUi.setState({ mode: "testnet" });
    });
    expect(offered()).toEqual(["dev"]);
    act(() => {
      useUi.setState({ mode: "mainnet" });
    });
    expect(offered()).toEqual(["real"]);
    expect(result.current.wallets.map(result.current.label)).toEqual(["Main · mainnet"]);
    expect(result.current.label({ id: "dev", label: "Main" })).toBe("Main");
  });

  it("marks wallets of the other vault, and the blocks that are off on mainnet", () => {
    const codes = (walletId: string): string[] => {
      useDocStore.getState().load(script(walletId));
      return validateNow()
        .issues.map(({ code }) => code)
        .filter((code) => code === "other-vault" || code === "mainnet-off");
    };
    expect(codes("real")).toEqual([]);
    useUi.setState({ mode: "fork" });
    expect(codes("real")).toEqual(["other-vault"]);
    expect(codes("dev")).toEqual([]);
    useUi.setState({ mode: "mainnet" });
    expect(codes("dev").sort()).toEqual(["mainnet-off", "other-vault"]);
    expect(codes("real")).toEqual(["mainnet-off"]);
  });

  it("does not start a mainnet run on a runner without mainnet, or a network without its RPC", async () => {
    useUi.setState({ mode: "mainnet" });
    useDocStore
      .getState()
      .load({ ...script("real"), nodes: script("real").nodes.slice(0, 1), edges: [] });
    expect(await startRun()).toContain("needs BASE_RPC_URL in .env");
    useRunner.setState({ connection: { ...CONNECTED, mainnetEnabled: false } });
    expect(await startRun()).toBe(MAINNET_LOCKED_HINT);
  });

  it("keeps the vaults apart in Wallets", async () => {
    useRunner.setState({ mainnetKeystore: status("mainnet", "unlocked") });
    render(<WalletsTab />);
    const labels = (): string[] =>
      within(screen.getByRole("list", { name: "Wallets" }))
        .getAllByTitle(/^0x/)
        .map((element) => element.title.slice(0, 4));
    const networks = (): (string | null)[] =>
      within(screen.getByRole("combobox", { name: "Network for balances" }))
        .getAllByRole("option")
        .map((option) => option.textContent);
    expect(labels()).toEqual(["0xaa"]);
    expect(networks()).toEqual(["Base fork"]);
    const user = userEvent.setup();
    await user.click(screen.getByRole("radio", { name: "Mainnet" }));
    expect(useRunner.getState().balanceChain).toBe("base");
    expect(labels()).toEqual(["0xbb"]);
    // Play money is not listed under real money.
    expect(screen.queryByRole("region", { name: "Simulated wallets" })).toBeNull();
    expect(networks()).toEqual(["Base", "Arbitrum One"]);
    await user.click(screen.getByRole("radio", { name: "Development" }));
    expect(labels()).toEqual(["0xaa"]);
  });

  it("creates the mainnet vault only with its phrase typed, and shows its own words", async () => {
    useRunner.setState({ mainnetKeystore: status("mainnet", "none"), balanceChain: "base" });
    const create = vi
      .spyOn(mainnetVault, "create")
      .mockResolvedValue(Array.from({ length: 24 }, (_, i) => `w${String(i)}`));
    const development = vi.spyOn(vault, "create");
    render(<WalletsTab />);
    const user = userEvent.setup();
    const password = "correct horse battery staple 77";
    await user.type(screen.getByLabelText("Password"), password);
    await user.type(screen.getByLabelText("Repeat the password"), password);
    const button = screen.getByRole("button", { name: "Create mainnet vault" });
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText(/to confirm$/), "create mainnet vault");
    await vi.waitFor(() => {
      expect(button).toBeEnabled();
    });
    await user.click(button);
    expect(await screen.findByText("Write these 24 mainnet words on paper")).toBeVisible();
    expect(create).toHaveBeenCalledWith(password, "create mainnet vault");
    expect(development).not.toHaveBeenCalled();
  });

  it("shows one vault and no switch while mainnet is off", () => {
    useRunner.setState({ mainnetKeystore: undefined });
    render(<WalletsTab />);
    expect(screen.queryByRole("radio", { name: "Mainnet" })).toBeNull();
    expect(screen.getByRole("list", { name: "Wallets" })).toBeVisible();
  });
});
