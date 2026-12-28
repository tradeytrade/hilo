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
  mainnetEnabled: true,
  mainnetNoticeSeen: true,
  mainnetKeystore: vault("none"),
  mainnetLimits: "careful",
};
const OFF: MainnetView = { ...VIEW, mainnetEnabled: false, mainnetKeystore: null };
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
      return Promise.resolve(
        Response.json({ wallets: [], chains: [chain("base", null), chain("bnb", "BNB_RPC_URL")] }),
      );
    });
    useUi.setState({ settings: true });
    useRunner.setState({
      connection: { state: "connected", version: "1", mainnetEnabled: false },
      mainnetKeystore: undefined,
      mainnetNoticeSeen: false,
      mainnetLimits: "careful",
      balanceChain: "anvil-base-fork",
      chains: [],
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    useUi.setState({ settings: false });
    useRunner.setState({ mainnetKeystore: undefined, chains: [] });
  });

  it("shows its notice the first time only", async () => {
    render(<SettingsDialog />);
    const user = userEvent.setup();
    const toggle = screen.getByRole("switch", { name: "Mainnet" });
    await user.click(toggle);
    expect(screen.getByText(/Mainnet moves real money/)).toBeVisible();
    expect(sent).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Turn on mainnet" }));
    expect(await screen.findByRole("button", { name: "Create your mainnet vault" })).toBeVisible();
    expect(toggle).toBeChecked();
    expect(await screen.findByText(/^BNB Chain\. Set each/)).toBeVisible();
    expect(screen.getByText("Base")).toBeVisible();

    answer = OFF;
    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    answer = VIEW;
    await user.click(toggle);
    expect(screen.queryByText(/Mainnet moves real money/)).toBeNull();
    expect(sent.map(({ body }) => body)).toEqual([
      { enabled: true },
      { enabled: false },
      { enabled: true },
    ]);
  });

  it("changes the limits with the mainnet vault password", async () => {
    useRunner.setState({
      connection: { state: "connected", version: "1", mainnetEnabled: true },
      mainnetKeystore: vault("locked"),
    });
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
