import { GraphSchema } from "@hilo/graph";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDocStore } from "../../document/doc-store";
import { useAutoSigning, type RuleView } from "../../runner/auto-signing-store";
import { useRunner } from "../../runner/runner-store";
import { useSchedules, type ScheduleView } from "../../runner/schedules-store";
import type { KeystoreStatus } from "../../runner/types";
import { useUi } from "../../ui-store";
import { SchedulesTab } from "../schedule/schedules-tab";
import { AutoSigningBadge } from "./auto-signing-badge";
import { AutoSigningPage } from "./auto-signing-page";

const HOUR = 3_600_000;
const SAVED = [
  { id: "scr", name: "Weekly DCA", updatedAt: 0 },
  { id: "scr2", name: "Sweep", updatedAt: 0 },
];
const vault = (kind: KeystoreStatus["kind"]): KeystoreStatus => ({
  kind,
  state: "unlocked",
  backupVerified: true,
  autoLockMinutes: 5,
});
const rule = (change: Partial<RuleView> = {}): RuleView => ({
  id: "r1",
  name: "Pay a friend",
  vault: "development",
  networks: ["anvil-base-fork"],
  wallets: ["w1"],
  actions: ["transfer"],
  anyToken: false,
  caps: [
    {
      chain: "anvil-base-fork",
      token: "native",
      symbol: "ETH",
      decimals: 18,
      perDay: "50000000000000000",
      spentToday: "10000000000000000",
      spentTotal: "10000000000000000",
    },
  ],
  recipients: { any: false, ownWallets: true, addresses: [] },
  scripts: "any",
  changedScripts: [],
  overrideLimits: false,
  state: "active",
  startedAt: Date.now(),
  expiresAt: Date.now() + 5.5 * HOUR,
  maxHours: 168,
  signedToday: 2,
  microUsdToday: "0",
  ...change,
});
const schedule = (change: Partial<ScheduleView> = {}): ScheduleView => ({
  id: "s1",
  scriptId: "scr",
  scriptName: "Weekly DCA",
  triggerId: "t",
  kind: "cron",
  cron: "0 9 * * 1",
  timezone: "UTC",
  mode: "testnet",
  network: "base",
  state: "paused",
  pausedReason: "The runner restarted.",
  createdAt: 0,
  missed: { count: 0, recent: [] },
  next: [],
  grant: undefined,
  resumable: true,
  request: {
    walletId: "w1",
    budgets: [],
    recipients: [],
    ownWallets: true,
    swaps: false,
    hours: 24,
  },
  ...change,
});

const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
/** A saved script that buys USDC with ETH on Base. */
const buying = (id: string): unknown => ({
  schemaVersion: 1,
  id,
  name: "Weekly DCA",
  settings: { chainDefault: "anvil-base-fork" },
  nodes: [
    { id: "t", type: "data.token", position: { x: 0, y: 0 }, config: { address: USDC } },
    { id: "b", type: "action.buyToken", position: { x: 9, y: 0 } },
  ],
  edges: [{ id: "e", from: { node: "t", pin: "token" }, to: { node: "b", pin: "token" } }],
});

describe("auto-signing in the editor (ADR-0028 §C6)", () => {
  let sent: { readonly method: string; readonly path: string; readonly body: unknown }[];

  beforeEach(() => {
    sent = [];
    sessionStorage.setItem("hilo:runner-session", `${"a".repeat(32)}.${"b".repeat(64)}`);
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const path = input as string;
      if (init?.method !== undefined && init.method !== "GET") {
        const { body } = init;
        sent.push({
          method: init.method,
          path,
          body: typeof body === "string" ? (JSON.parse(body) as unknown) : undefined,
        });
      }
      const saved = /scripts\/(\w+)$/.exec(path)?.[1];
      if (saved !== undefined) {
        return Promise.resolve(Response.json(buying(saved)));
      }
      const { rules } = useAutoSigning.getState();
      const { schedules } = useSchedules.getState();
      return Promise.resolve(Response.json({ rules, schedules, scripts: SAVED, telegram: false }));
    });
    useUi.setState({ mode: "fork", settings: false });
    useAutoSigning.setState({ rules: [] });
    useSchedules.setState({ schedules: [] });
    useRunner.setState({
      connection: { state: "connected", version: "1" },
      keystore: vault("development"),
      mainnetKeystore: vault("mainnet"),
      wallets: [
        {
          id: "w1",
          vault: "development",
          family: "evm",
          index: 0,
          address: `0x${"a".repeat(40)}`,
          label: "Main",
        },
      ],
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
    useUi.setState({ mode: "simulation", settings: false });
    useAutoSigning.setState({ rules: [] });
    useSchedules.setState({ schedules: [] });
    useRunner.setState({ keystore: undefined, mainnetKeystore: undefined, wallets: [] });
  });

  it("shows nothing in the top bar until something may sign", async () => {
    render(<AutoSigningBadge />);
    expect(screen.queryByRole("button")).toBeNull();
    useAutoSigning.setState({ rules: [rule(), rule({ id: "r2", state: "expired" })] });
    const badge = await screen.findByRole("button", {
      name: "Auto-signing: 1 rule, expires in 5 h",
    });
    await userEvent.click(badge);
    expect(useUi.getState()).toMatchObject({ settings: true, settingsPage: "auto-signing" });
  });

  it("says it in capitals on mainnet, and what is paused when nothing signs", async () => {
    render(<AutoSigningBadge />);
    useAutoSigning.setState({
      rules: [rule(), rule({ id: "r2", vault: "mainnet", expiresAt: Date.now() + 100 * HOUR })],
    });
    expect(
      await screen.findByRole("button", { name: /^AUTO-SIGNING ON MAINNET: 2 rules/ }),
    ).toHaveClass("motion-safe:animate-pulse");
    useAutoSigning.setState({ rules: [rule({ state: "paused" })] });
    useSchedules.setState({ schedules: [schedule()] });
    expect(await screen.findByRole("button", { name: "Paused: 1 rule, 1 schedule" })).toBeVisible();
  });

  it("lists rules in words with what they used, and pauses one without a password", async () => {
    useAutoSigning.setState({ rules: [rule()] });
    render(<AutoSigningPage />);
    const card = screen.getByRole("listitem", { name: "Pay a friend" });
    expect(card).toHaveTextContent(
      "Transfers on Base fork, from Main to your own wallets, in any script.",
    );
    expect(card).toHaveTextContent("Signed 2 in 24 h");
    expect(card).toHaveTextContent("0.01 of 0.05 ETH in 24 h");
    await userEvent.click(within(card).getByRole("button", { name: "Pause" }));
    expect(sent).toEqual([
      { method: "POST", path: "/api/v1/auto-signing/rules/r1/pause", body: undefined },
    ]);
  });

  it("resumes what a restart paused, together, leaving out what is unticked", async () => {
    useAutoSigning.setState({
      rules: [rule({ state: "paused" }), rule({ id: "r2", name: "Other", state: "paused" })],
    });
    useSchedules.setState({ schedules: [schedule(), schedule({ id: "s2", resumable: false })] });
    render(<AutoSigningPage />);
    const panel = screen.getByRole("region", { name: "Review and resume" });
    expect(within(panel).getAllByRole("checkbox")).toHaveLength(3);
    await userEvent.click(within(panel).getByRole("checkbox", { name: /^Other/ }));
    await userEvent.type(within(panel).getByLabelText("Vault password"), "the password");
    await userEvent.click(within(panel).getByRole("button", { name: "Resume" }));
    await waitFor(() => {
      expect(sent).toEqual([
        {
          method: "POST",
          path: "/api/v1/auto-signing/resume",
          body: {
            vault: "development",
            rules: ["r1"],
            schedules: ["s1"],
            password: "the password",
          },
        },
      ]);
    });
  });

  it("suggests $100 a day for everything on mainnet, and lets it be removed", async () => {
    useUi.setState({ mode: "mainnet" });
    render(<AutoSigningPage />);
    const card = screen.getByRole("region", { name: "Auto-approve everything" });
    const turnOn = async (): Promise<void> => {
      await userEvent.type(within(card).getByLabelText("Mainnet vault password"), "the password");
      await userEvent.click(within(card).getByRole("button", { name: "Turn on" }));
    };
    await userEvent.click(within(card).getByRole("button", { name: "Turn on" }));
    const cap = within(card).getByLabelText("Most in 24 hours, in dollars");
    expect(cap).toHaveValue("100");
    await turnOn();
    await userEvent.clear(cap);
    await turnOn();
    const body = {
      vault: "mainnet",
      overrideLimits: false,
      hours: 24,
      password: "the password",
    };
    await waitFor(() => {
      expect(sent.map((request) => request.body)).toEqual([{ ...body, capUsd: "100" }, body]);
    });
  });

  it("makes a rule from the form, with amounts suggested and nothing typed but the name", async () => {
    render(<AutoSigningPage />);
    await userEvent.click(screen.getByRole("button", { name: "New rule" }));
    const form = screen.getByRole("region", { name: "New rule" });
    await userEvent.type(within(form).getByLabelText("Name"), "Small sends");
    expect(within(form).getByLabelText("What it allows")).toHaveTextContent(
      "Transfers and swaps on Base fork, from any wallet to your own wallets, in any script.",
    );
    expect(within(form).getByText("For up to 30 days, choose one wallet.")).toBeVisible();
    await userEvent.click(within(form).getByRole("checkbox", { name: "Any wallet" }));
    expect(within(form).queryByText(/^For up to 30 days/)).toBeNull();
    await userEvent.type(within(form).getByLabelText("Vault password"), "the password");
    await userEvent.click(within(form).getByRole("button", { name: "Turn it on" }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]).toMatchObject({
      path: "/api/v1/auto-signing/rules",
      body: {
        password: "the password",
        rule: {
          name: "Small sends",
          networks: ["anvil-base-fork"],
          wallets: ["w1"],
          caps: [{ token: "native", perTx: "0.01", perDay: "0.05", total: "0.2" }],
        },
      },
    });
  });

  it("pins a script to its version unless that is turned off", async () => {
    render(<AutoSigningPage />);
    await userEvent.click(screen.getByRole("button", { name: "New rule" }));
    const form = screen.getByRole("region", { name: "New rule" });
    await userEvent.type(within(form).getByLabelText("Name"), "DCA");
    const box = (name: string): HTMLElement => within(form).getByRole("checkbox", { name });
    await waitFor(async () => {
      if (within(form).queryByRole("checkbox", { name: "Weekly DCA" }) === null) {
        await userEvent.click(box("Any script"));
      }
      expect(box("Weekly DCA")).toBeInTheDocument();
    });
    if (!(box("Weekly DCA") as HTMLInputElement).checked) {
      await userEvent.click(box("Weekly DCA"));
    }
    const pin = "Pin to this script version";
    expect(box(pin)).toBeChecked();
    await userEvent.click(box("Sweep"));
    expect(box(pin)).toBeChecked();
    // Once turned off, a script added later is not pinned either.
    await userEvent.click(box(pin));
    await userEvent.click(box("Sweep"));
    await userEvent.click(box("Sweep"));
    expect(box(pin)).not.toBeChecked();
    const save = async (): Promise<void> => {
      await userEvent.type(within(form).getByLabelText("Vault password"), "the password");
      await userEvent.click(within(form).getByRole("button", { name: "Turn it on" }));
    };
    await save();
    await waitFor(() => {
      expect(sent[0]?.body).toMatchObject({
        rule: {
          scripts: [
            { id: "scr", pinned: false },
            { id: "scr2", pinned: false },
          ],
        },
      });
    });
  });

  it("lists the tokens a chosen script buys, as only bought", async () => {
    render(<AutoSigningPage />);
    await userEvent.click(screen.getByRole("button", { name: "New rule" }));
    const form = screen.getByRole("region", { name: "New rule" });
    const box = (name: string): HTMLElement => within(form).getByRole("checkbox", { name });
    await userEvent.type(within(form).getByLabelText("Name"), "DCA");
    await waitFor(async () => {
      if (within(form).queryByRole("checkbox", { name: "Weekly DCA" }) === null) {
        await userEvent.click(box("Any script"));
      }
      expect(box("Weekly DCA")).toBeInTheDocument();
    });
    if (!(box("Weekly DCA") as HTMLInputElement).checked) {
      await userEvent.click(box("Weekly DCA"));
    }
    const row = await within(form).findByRole("listitem", { name: "USDC on Base fork" });
    expect(within(row).getByRole("checkbox", { name: /^Only bought/ })).toBeChecked();
    expect(within(row).queryByLabelText("Per transaction")).toBeNull();
    // Removed while any token is allowed, it comes back with the list.
    await userEvent.click(box("Any token, not only these"));
    await userEvent.click(within(row).getByRole("button", { name: /^Remove/ }));
    await userEvent.click(box("Any token, not only these"));
    await within(form).findByRole("listitem", { name: "USDC on Base fork" });
    // A second script that buys the same adds nothing. Without either, it goes.
    await userEvent.click(box("Sweep"));
    await userEvent.click(box("Weekly DCA"));
    await waitFor(() => {
      expect(within(form).getAllByRole("listitem")).toHaveLength(2);
    });
    await userEvent.click(box("Sweep"));
    await waitFor(() => {
      expect(within(form).getAllByRole("listitem")).toHaveLength(1);
    });
    await userEvent.click(box("Sweep"));
    await within(form).findByRole("listitem", { name: "USDC on Base fork" });
    await userEvent.type(within(form).getByLabelText("Vault password"), "the password");
    await userEvent.click(within(form).getByRole("button", { name: "Turn it on" }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect((sent[0]?.body as { rule: { caps: unknown[] } }).rule.caps).toEqual([
      expect.objectContaining({ token: "native", perTx: "0.01" }),
      {
        chain: "anvil-base-fork",
        token: USDC,
        perTx: "",
        perDay: "",
        total: "",
        buyOnly: true,
      },
    ]);
  });

  it("says when a pinned script changed since", () => {
    useAutoSigning.setState({ rules: [rule({ changedScripts: ["Weekly DCA"] })] });
    render(<AutoSigningPage />);
    expect(screen.getByRole("listitem", { name: "Pay a friend" })).toHaveTextContent(
      '"Weekly DCA" changed since, so this rule does not sign for it.',
    );
  });

  it("schedules on mainnet with its wallets and password, for 12 hours unless changed", async () => {
    useUi.setState({ mode: "mainnet" });
    useRunner.setState((state) => ({
      wallets: [
        ...state.wallets,
        {
          id: "real",
          vault: "mainnet",
          family: "evm",
          index: 0,
          address: `0x${"b".repeat(40)}`,
          label: "Real",
        },
      ],
    }));
    useDocStore.getState().load(
      GraphSchema.parse({
        schemaVersion: 1,
        id: "scr",
        name: "Weekly",
        settings: { chainDefault: "base" },
        nodes: [
          {
            id: "t",
            type: "trigger.schedule",
            position: { x: 0, y: 0 },
            config: { cron: "0 9 * * 1", timezone: "UTC" },
          },
        ],
        edges: [],
      }),
    );
    render(<SchedulesTab />);
    const form = screen.getByRole("form", { name: "Schedule this script" });
    expect(within(form).getByLabelText("Mainnet vault password")).toBeVisible();
    expect(within(form).getByRole("option", { name: "12 h" })).toHaveProperty("selected", true);
    expect(within(form).getByText(/Real/)).toBeInTheDocument();
    expect(within(form).queryByText(/Main\b/)).toBeNull();
    await userEvent.selectOptions(
      within(form).getByRole("option", { name: "30 days" }).closest("select") as HTMLElement,
      "720",
    );
    expect(within(form).getByLabelText("Runs covered")).toHaveTextContent(
      /^Covers [45] runs, the last on /,
    );
  });
});
