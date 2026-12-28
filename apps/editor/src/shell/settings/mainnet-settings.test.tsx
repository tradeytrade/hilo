import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRunner } from "../../runner/runner-store";
import type { KeystoreStatus, MainnetView } from "../../runner/types";
import { useUi } from "../../ui-store";
import { SettingsDialog } from "./settings-dialog";

vi.mock("../../runner/runner-proof", () => ({
  runnerProvesSession: () => Promise.resolve("proven"),
}));

const vault = (state: KeystoreStatus["state"]): KeystoreStatus => ({
  kind: "mainnet",
  state,
  backupVerified: state !== "none",
  autoLockMinutes: 5,
});
const VIEW: MainnetView = {
  mainnetKeystore: vault("none"),
  mainnetLimits: "careful",
};
const chain = (key: string, needs: string | null) => ({
  key,
  name: key,
  network: "mainnet" as const,
  family: "evm" as const,
  addressUrl: null,
  faucetUrl: null,
  needs,
});

describe("Mainnet in Settings", () => {
  let sent: { readonly path: string; readonly body: unknown }[];
  let answer: MainnetView;

  beforeEach(() => {
    sent = [];
    answer = VIEW;
    sessionStorage.setItem("hilo:runner-session", `${"a".repeat(32)}.${"b".repeat(64)}`);
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (init?.method === "PUT") {
        sent.push({ path: input as string, body: JSON.parse(init.body as string) as unknown });
        return Promise.resolve(Response.json(answer));
      }
      return Promise.resolve(Response.json({}));
    });
    useUi.setState({ settings: true });
    useRunner.setState({
      connection: { state: "connected", version: "1" },
      mainnetKeystore: vault("none"),
      mainnetLimits: "careful",
      balanceChain: "anvil-base-fork",
      chains: [chain("base", null), chain("bnb", "Add BNB_RPC_URL to .env.")],
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    useUi.setState({ settings: false });
    useRunner.setState({ mainnetKeystore: undefined, chains: [] });
  });

  it("says which networks are ready, and which setting each other one needs", () => {
    render(<SettingsDialog />);
    const networks = screen.getByLabelText("Networks");
    expect(networks).toHaveTextContent("BaseReady");
    expect(networks).toHaveTextContent("BNB ChainAdd BNB_RPC_URL to .env.");
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByRole("button", { name: "Create your mainnet vault" })).toBeVisible();
  });

  it("changes the limits with the mainnet vault password", async () => {
    useRunner.setState({ mainnetKeystore: vault("locked") });
    render(<SettingsDialog />);
    const user = userEvent.setup();
    expect(screen.queryByLabelText("Password")).toBeNull();
    await user.click(screen.getByRole("radio", { name: "No limits" }));
    await user.type(screen.getByLabelText("Password"), "the mainnet one");
    answer = { ...VIEW, mainnetKeystore: vault("locked"), mainnetLimits: "none" };
    await user.click(screen.getByRole("button", { name: "Use No limits" }));
    await vi.waitFor(() => {
      expect(screen.queryByLabelText("Password")).toBeNull();
    });
    expect(sent).toEqual([
      { path: "/api/v1/limits/preset", body: { preset: "none", password: "the mainnet one" } },
    ]);
    expect(screen.getByRole("radio", { name: "No limits" })).toBeChecked();
  });
});
