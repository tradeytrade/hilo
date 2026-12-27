import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { vault } from "../../runner/runner-store";
import type { ResetBalance, ResetPreview } from "../../runner/types";
import { VaultResetDialog } from "./vault-reset-dialog";

const PREVIEW: ResetPreview = {
  vault: true,
  wallets: [
    { id: "a", label: "Main", family: "evm", address: `0x${"ab".repeat(20)}`, archived: false },
    {
      id: "s",
      label: "Main (Solana)",
      family: "solana",
      address: "So1aNa".repeat(7),
      archived: false,
    },
    { id: "x", label: "Spare", family: "evm", address: `0x${"cd".repeat(20)}`, archived: true },
  ],
  schedules: 1,
  runs: 12,
  transactions: 11,
  spends: 11,
  scriptsKept: 4,
  blockers: [],
};

const BALANCES: ResetBalance[] = [
  {
    walletId: "a",
    check: {
      empty: false,
      networks: [
        {
          chain: "base-sepolia",
          name: "Base Sepolia",
          version: "testnet",
          state: "holds",
          holdings: ["0.25 ETH"],
        },
        { chain: "sepolia", name: "Sepolia", version: "testnet", state: "empty", holdings: [] },
      ],
    },
  },
  {
    walletId: "s",
    check: {
      empty: false,
      networks: [
        {
          chain: "solana-devnet",
          name: "Solana Devnet",
          version: "testnet",
          state: "unchecked",
          holdings: [],
          problem: "The RPC did not answer.",
        },
      ],
    },
  },
  { walletId: "x", check: { empty: true, networks: [] } },
];

describe("resetting the development vault", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function open(
    preview = PREVIEW,
    balances: Promise<readonly ResetBalance[]> = Promise.resolve(BALANCES),
  ) {
    vi.spyOn(vault, "resetPreview").mockResolvedValue(preview);
    vi.spyOn(vault, "resetBalances").mockReturnValue(balances);
    const reset = vi.spyOn(vault, "reset").mockResolvedValue();
    const onClose = vi.fn();
    render(<VaultResetDialog onClose={onClose} />);
    return { reset, onClose };
  }

  it("shows what goes, what stays and what each wallet holds", async () => {
    open();
    const removed = await screen.findByRole("region", { name: "What is removed" });
    expect(removed).toHaveTextContent("3 wallets (1 removed earlier)");
    expect(removed).toHaveTextContent("Spare");
    expect(removed).toHaveTextContent("1 schedule and their grants");
    expect(removed).toHaveTextContent("12 runs and 11 transactions");
    expect(removed).toHaveTextContent("Your 4 saved scripts, spending limits and other settings");
    const held = await screen.findByRole("region", { name: "What the wallets hold" });
    await vi.waitFor(() => {
      expect(held).toHaveAttribute("aria-busy", "false");
    });
    const rows = within(held)
      .getAllByRole("listitem")
      .map((row) => row.textContent);
    expect(rows).toEqual([
      "MainBase Sepolia0.25 ETH",
      "Main (Solana)Solana DevnetCould not check: The RPC did not answer.",
    ]);
    expect(held).toHaveTextContent("only the old 24 words reach these funds");
  });

  it("needs the balances, the password and the exact phrase, then resets", async () => {
    let answer: (balances: readonly ResetBalance[]) => void = () => undefined;
    const { reset, onClose } = open(
      PREVIEW,
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: "Reset vault" });
    await user.type(screen.getByLabelText("Vault password"), "a long enough password");
    await user.type(screen.getByLabelText(/to confirm$/), "Reset Development Vault");
    // Not before the balances were read.
    expect(button).toBeDisabled();
    answer(BALANCES);
    await vi.waitFor(() => {
      expect(button).toBeEnabled();
    });
    await user.clear(screen.getByLabelText(/to confirm$/));
    await user.type(screen.getByLabelText(/to confirm$/), "reset development");
    expect(button).toBeDisabled();
    await user.type(screen.getByLabelText(/to confirm$/), " vault");
    await user.click(button);
    expect(reset).toHaveBeenCalledWith("a long enough password", "reset development vault");
    await vi.waitFor(() => {
      expect(onClose).toHaveBeenCalled();
    });
  });

  it("says what stops it, and never resets then", async () => {
    const { reset } = open({
      ...PREVIEW,
      blockers: ["1 run is running. Stop it first."],
    });
    const user = userEvent.setup();
    expect(await screen.findByRole("list", { name: "What stops the reset" })).toHaveTextContent(
      "1 run is running. Stop it first.",
    );
    await user.type(screen.getByLabelText("Vault password"), "a long enough password");
    await user.type(screen.getByLabelText(/to confirm$/), "reset development vault");
    expect(screen.getByRole("button", { name: "Reset vault" })).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(reset).not.toHaveBeenCalled();
  });

  it("shows the runner's answer when it refuses", async () => {
    const { reset, onClose } = open();
    reset.mockRejectedValue(new Error("Wrong password."));
    const user = userEvent.setup();
    await screen.findByRole("region", { name: "What is removed" });
    await user.type(screen.getByLabelText("Vault password"), "not it");
    await user.type(screen.getByLabelText(/to confirm$/), "reset development vault");
    const button = screen.getByRole("button", { name: "Reset vault" });
    await vi.waitFor(() => {
      expect(button).toBeEnabled();
    });
    await user.click(button);
    expect(await screen.findByRole("status")).toHaveTextContent("Wrong password.");
    expect(onClose).not.toHaveBeenCalled();
  });
});
