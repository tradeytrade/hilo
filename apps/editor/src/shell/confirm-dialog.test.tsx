import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirmationAsked, useConfirmations } from "../runner/confirm-store";
import { useRunner } from "../runner/runner-store";
import type { ConfirmationView } from "../runner/types";
import { ConfirmDialog } from "./confirm-dialog";

const REQUEST: ConfirmationView = {
  id: "c1",
  runId: "run-1",
  title: "Send 0.25 ETH",
  lines: [
    ["From", "Main (0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266)"],
    ["To", "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"],
    ["Network fee (at most)", "0.0001 ETH"],
  ],
  digest: "ab".repeat(32),
  stepUp: undefined,
  createdAt: 0,
};

describe("the confirmation dialog", () => {
  let calls: { url: string; body: unknown }[];
  let answer: { status: number; body: unknown };

  beforeEach(() => {
    calls = [];
    answer = { status: 200, body: { ok: true } };
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: { body?: string }) => {
        calls.push({ url, body: init?.body === undefined ? undefined : JSON.parse(init.body) });
        return Promise.resolve(
          new Response(JSON.stringify(answer.body), { status: answer.status }),
        );
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    useConfirmations.setState({ pending: [] });
    useRunner.setState({ mainnetConfirmed: false });
  });

  it("shows exactly what will be signed, and approves that digest", async () => {
    confirmationAsked(REQUEST);
    render(<ConfirmDialog />);
    const dialog = screen.getByRole("dialog", { name: "Send 0.25 ETH" });
    expect(dialog).toHaveTextContent("0x70997970C51812dc3A010C7d01b50e0d17dc79C8");
    expect(dialog).toHaveTextContent("Network fee (at most)");
    expect(screen.queryByLabelText("Vault password")).toBeNull();

    await userEvent.setup().click(screen.getByRole("button", { name: "Approve and send" }));
    expect(calls).toEqual([
      { url: "/api/v1/confirmations/c1", body: { approve: true, digest: REQUEST.digest } },
    ]);
    await vi.waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("cannot be dismissed by Escape: only Approve or Decline answer it", async () => {
    confirmationAsked(REQUEST);
    render(<ConfirmDialog />);
    const user = userEvent.setup();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Decline" }));
    expect(calls).toEqual([{ url: "/api/v1/confirmations/c1", body: { approve: false } }]);
  });

  it("needs the vault password above a limit, and keeps the dialog open when it is wrong", async () => {
    confirmationAsked({ ...REQUEST, stepUp: "2 ETH is above your limit per transaction." });
    render(<ConfirmDialog />);
    expect(screen.getByRole("dialog")).toHaveTextContent("above your limit per transaction");
    const approve = screen.getByRole("button", { name: "Approve and send" });
    expect(approve).toBeDisabled();

    const user = userEvent.setup();
    answer = { status: 401, body: { error: "Wrong password." } };
    await user.type(screen.getByLabelText("Vault password"), "a wrong guess");
    await user.click(approve);
    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong password.");
    expect(screen.getByLabelText("Vault password")).toHaveValue("");
    expect(screen.getByRole("dialog")).toBeVisible();

    answer = { status: 200, body: { ok: true } };
    await user.type(screen.getByLabelText("Vault password"), "the right one");
    await user.click(approve);
    expect(calls.at(-1)).toEqual({
      url: "/api/v1/confirmations/c1",
      body: { approve: true, digest: REQUEST.digest, password: "the right one" },
    });
  });

  it("shows the next question after one is answered, starting fresh", async () => {
    confirmationAsked({ ...REQUEST, stepUp: "Unlimited approval." });
    confirmationAsked({ ...REQUEST, id: "c2", title: "Send 1 ETH" });
    render(<ConfirmDialog />);
    expect(screen.getByText("1 of 2 waiting")).toBeVisible();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Vault password"), "typed for the first");
    await user.click(screen.getByRole("button", { name: "Decline" }));
    expect(await screen.findByRole("dialog", { name: "Send 1 ETH" })).toBeVisible();
    expect(screen.queryByLabelText("Vault password")).toBeNull();
    expect(calls).toEqual([{ url: "/api/v1/confirmations/c1", body: { approve: false } }]);
  });

  describe("on mainnet", () => {
    const MAINNET: ConfirmationView = {
      ...REQUEST,
      title: "Swap 0.01 ETH for USDC",
      chain: "base",
      typeNetwork: "base",
    };

    it("says so in the title and the bar, and wants the network's name once per tab", async () => {
      confirmationAsked(MAINNET);
      confirmationAsked({ ...MAINNET, id: "c2" });
      render(<ConfirmDialog />);
      const dialog = screen.getByRole("dialog", { name: "Mainnet: Swap 0.01 ETH for USDC" });
      expect(dialog).toHaveTextContent("Base · MAINNET Real money");
      const approve = screen.getByRole("button", { name: "Approve and send" });
      expect(approve).toBeDisabled();
      const user = userEvent.setup();
      const field = screen.getByLabelText(/Type “base”/);
      await user.type(field, "ethereum");
      expect(approve).toBeDisabled();
      await user.clear(field);
      await user.type(field, "Base");
      await user.click(approve);
      expect(calls).toEqual([
        {
          url: "/api/v1/confirmations/c1",
          body: { approve: true, digest: REQUEST.digest, network: "Base" },
        },
      ]);
      await vi.waitFor(() => {
        expect(screen.queryByText("1 of 2 waiting")).toBeNull();
      });
      // The second question of this tab still says mainnet, but does not ask for the name again.
      expect(screen.getByRole("dialog", { name: /^Mainnet: / })).toBeVisible();
      expect(screen.queryByLabelText(/Type “base”/)).toBeNull();
      expect(screen.getByRole("button", { name: "Approve and send" })).toBeEnabled();
    });

    it("asks for the mainnet password, and for a typed allow above the slippage maximum", async () => {
      useRunner.setState({ mainnetConfirmed: true });
      confirmationAsked({
        ...MAINNET,
        stepUp: "0.01 ETH is above 0.002 ETH.",
        typeAllow: "5 % slippage: you could get that much less than quoted.",
      });
      render(<ConfirmDialog />);
      expect(screen.queryByLabelText("Vault password")).toBeNull();
      const user = userEvent.setup();
      await user.type(screen.getByLabelText("Mainnet vault password"), "the mainnet one");
      const approve = screen.getByRole("button", { name: "Approve and send" });
      expect(approve).toBeDisabled();
      await user.type(screen.getByLabelText(/Type “allow”/), "allow");
      await user.click(approve);
      expect(calls[0]?.body).toEqual({
        approve: true,
        digest: REQUEST.digest,
        password: "the mainnet one",
        allow: "allow",
      });
    });

    it("never says mainnet about a fork or a testnet", () => {
      confirmationAsked({ ...REQUEST, chain: "anvil-base-fork" });
      render(<ConfirmDialog />);
      expect(screen.getByRole("dialog", { name: "Send 0.25 ETH" })).not.toHaveTextContent(
        /mainnet/i,
      );
    });
  });
});
