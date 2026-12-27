import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRunner } from "../../runner/runner-store";
import type { NetworkCheckView, RemovalView, RunnerChain, RunnerWallet } from "../../runner/types";
import { useRemovals } from "../../runner/wallet-removal";
import { WalletList } from "./wallet-list";

const WALLETS: RunnerWallet[] = [
  {
    id: "a",
    vault: "development",
    family: "evm",
    index: 0,
    address: `0x${"ab".repeat(20)}`,
    label: "Main",
  },
  {
    id: "b",
    vault: "development",
    family: "evm",
    index: 1,
    address: `0x${"cd".repeat(20)}`,
    label: "Spare",
  },
];
const CHAINS: RunnerChain[] = [
  {
    key: "base-sepolia",
    name: "Base Sepolia",
    network: "testnet",
    family: "evm",
    addressUrl: null,
    faucetUrl: null,
  },
];
const NOTE = "EVM networks cannot list every token an address holds.";

const network = (name: string, more: Partial<NetworkCheckView> = {}): NetworkCheckView => ({
  chain: name.toLowerCase().replace(" ", "-"),
  name,
  version: "testnet",
  state: "empty",
  holdings: [],
  ...more,
});

const review = (id: string, more: Partial<RemovalView> = {}): RemovalView => ({
  walletId: id,
  blockers: [],
  removable: false,
  reason: "Spare has not been checked yet.",
  note: NOTE,
  ...more,
});

/** Answers the editor's calls the way the runner would; `answers` maps "METHOD path" to JSON. */
function fakeRunner(answers: Record<string, unknown>): string[] {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((path: string, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${path}`;
      calls.push(key);
      const body = answers[key] ?? {};
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
    }),
  );
  return calls;
}

describe("removing a wallet", () => {
  beforeEach(() => {
    useRunner.setState({
      wallets: WALLETS,
      archivedWallets: [],
      chains: CHAINS,
      balanceChain: "base-sepolia",
      balances: new Map(),
      tokenBalances: new Map(),
    });
    useRemovals.setState({ reviews: new Map(), checking: new Set() });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("turns Remove off, and says why, when a rule keeps the wallet", async () => {
    const why = "Main is your only EVM wallet. Create another one before removing it.";
    fakeRunner({
      "GET /api/v1/wallets/a/removal": review("a", {
        blockers: [{ kind: "last", message: why }],
        reason: why,
      }),
      "GET /api/v1/wallets/b/removal": review("b"),
    });
    render(<WalletList onWords={() => undefined} />);
    const main = await screen.findByRole("button", { name: "Remove Main" });
    await vi.waitFor(() => {
      expect(main).toHaveAttribute("aria-disabled", "true");
    });
    expect(main).toHaveAttribute("title", why);
    fireEvent.click(main);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Remove Spare" })).toHaveAttribute(
      "aria-disabled",
      "false",
    );
  });

  it("checks every network, shows each result, and keeps a wallet with dust on one", async () => {
    const held = review("b", {
      reason: "Spare still holds 0.000001 POL on Polygon Amoy. Move it out first.",
      check: {
        checkedAt: Date.now(),
        empty: false,
        networks: [
          network("Base Sepolia"),
          network("Polygon Amoy", { state: "holds", holdings: ["0.000001 POL"] }),
          network("BNB", { version: "mainnet", state: "unchecked", problem: "Too many requests." }),
        ],
      },
    });
    const calls = fakeRunner({ "POST /api/v1/wallets/b/removal/check": held });
    render(<WalletList onWords={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Spare" }));
    const dialog = screen.getByRole("dialog", { name: "Remove Spare from Hilo?" });
    // While checking: rows that keep the dialog's size, and Remove off.
    expect(within(dialog).getByText("Checking every network…")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "Remove wallet" })).toBeDisabled();

    await within(dialog).findByText("Empty");
    const rows = within(dialog).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "Base SepoliaEmpty",
      "Polygon Amoy0.000001 POL",
      "BNBread onlyCould not check: Too many requests.",
    ]);
    expect(within(dialog).getByText(NOTE)).toBeInTheDocument();
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "Spare still holds 0.000001 POL on Polygon Amoy. Move it out first.",
    );
    expect(within(dialog).getByRole("button", { name: "Remove wallet" })).toBeDisabled();
    expect(calls).toContain("POST /api/v1/wallets/b/removal/check");
  });

  it("removes an empty wallet without a password", async () => {
    const empty = review("b", {
      removable: true,
      reason: "Spare holds nothing on any network Hilo checked.",
      check: { checkedAt: Date.now(), empty: true, networks: [network("Base Sepolia")] },
    });
    const calls = fakeRunner({
      "POST /api/v1/wallets/b/removal/check": empty,
      "POST /api/v1/wallets/b/archive": { ...empty, removed: true },
      "GET /api/v1/wallets": {
        wallets: [WALLETS[0]],
        archived: [{ ...WALLETS[1], archivedAt: 1 }],
      },
    });
    render(<WalletList onWords={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove Spare" }));
    const remove = await screen.findByRole("button", { name: "Remove wallet" });
    await vi.waitFor(() => {
      expect(remove).toBeEnabled();
    });
    expect(screen.queryByLabelText(/password/i)).toBeNull();
    await act(async () => {
      fireEvent.click(remove);
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(calls).toContain("POST /api/v1/wallets/b/archive");
    expect(screen.getByText("Removed wallets (1)")).toBeInTheDocument();
  });

  it("lists removed wallets of the family, each with Restore", async () => {
    useRunner.setState({
      wallets: [WALLETS[0]!],
      archivedWallets: [
        { ...WALLETS[1]!, archivedAt: 1 },
        {
          id: "s",
          vault: "development",
          family: "solana",
          index: 0,
          address: "So1ana",
          label: "Sol",
          archivedAt: 2,
        },
      ],
    });
    const calls = fakeRunner({ "GET /api/v1/wallets": { wallets: WALLETS, archived: [] } });
    render(<WalletList onWords={() => undefined} />);
    fireEvent.click(screen.getByText("Removed wallets (1)"));
    const list = screen.getByRole("list", { name: "Removed wallets" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    fireEvent.click(within(list).getByRole("button", { name: "Restore Spare" }));
    await vi.waitFor(() => {
      expect(calls).toContain("POST /api/v1/wallets/b/restore");
    });
  });
});
