import { GraphSchema, type GraphNode } from "@hilo/graph";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addBlock } from "../canvas/actions";
import { syncFlow, useFlowStore } from "../canvas/flow-store";
import { emptyGraph, useDocStore } from "../document/doc-store";
import { issuesOf } from "../document/issues";
import { useRunner } from "../runner/runner-store";
import { useUi } from "../ui-store";
import { PropertiesTab } from "./properties-tab";

const wallet = (id: string, label: string, family: "evm" | "solana" = "evm") =>
  ({
    id,
    label,
    family,
    index: 0,
    address:
      family === "evm" ? `0x${"ab".repeat(20)}` : "7QPgyQwNLqnoSwHEuK8wKy2Y3Ani6EHoZRihTuWkwxbc",
  }) as never;

const node = (id: string): GraphNode => {
  const found = useDocStore.getState().doc.nodes.find((each) => each.id === id);
  if (found === undefined) {
    throw new Error("No such block.");
  }
  return found;
};

const codes = (): string[] => issuesOf(useDocStore.getState().doc).map(({ code }) => code);

/** Opens a script with one block and selects it. */
function open(type: string, config: GraphNode["config"]): string {
  const id = "n1";
  useDocStore.getState().load(
    GraphSchema.parse({
      ...emptyGraph(),
      nodes: [{ id, type, position: { x: 0, y: 0 }, config }],
    }),
  );
  syncFlow();
  useFlowStore.getState().select(new Set([id]));
  return id;
}

describe("picking wallets in a block", () => {
  beforeEach(() => {
    useDocStore.getState().load(emptyGraph());
    useRunner.setState({
      connection: { state: "connected", version: "0.4.0", mainnetEnabled: false },
      wallets: [
        wallet("w-sol", "Sol", "solana"),
        wallet("w-main", "Main"),
        wallet("w-2", "Second"),
      ],
      archivedWallets: [],
      walletsKnown: true,
    });
  });

  it("starts a new Wallet block with a real wallet of the script's network", () => {
    const id = addBlock("wallet.select", { x: 0, y: 0 });
    expect(node(id).config).toMatchObject({ walletId: "w-main" });
    expect(codes()).not.toContain("unknown-wallet");
  });

  it("asks for one when there is none for the network", () => {
    useRunner.setState({ wallets: [wallet("w-sol", "Sol", "solana")] });
    const id = addBlock("wallet.select", { x: 0, y: 0 });
    expect(node(id).config).toMatchObject({ walletId: "" });
    expect(codes()).toContain("invalid-config");
  });

  it("shows an unknown wallet as unknown, so the first one can be picked straight away", async () => {
    const id = open("wallet.select", { walletId: "w-gone" });
    render(<PropertiesTab />);
    const picker = screen.getByRole("combobox", { name: /wallet/i });
    expect(picker).toHaveDisplayValue("Unknown wallet");
    await userEvent.selectOptions(picker, "Main");
    expect(node(id).config).toMatchObject({ walletId: "w-main" });
    expect(picker).toHaveDisplayValue("Main");
  });

  it("lets a wallet that is gone be unticked from a list", async () => {
    const id = open("list.wallets", { use: "chosen", walletIds: ["w-gone", "w-main"] });
    render(<PropertiesTab />);
    await userEvent.click(screen.getByRole("checkbox", { name: "Unknown wallet" }));
    expect(node(id).config).toMatchObject({ walletIds: ["w-main"] });
    expect(screen.queryByRole("checkbox", { name: "Unknown wallet" })).toBeNull();
  });

  describe("with a mainnet vault too", () => {
    const real = (id: string, label: string) => ({
      ...(wallet(id, label) as object),
      vault: "mainnet",
    });

    beforeEach(() => {
      // The mainnet wallet comes first, so order alone never picks the right one.
      useRunner.setState({
        wallets: [real("m-main", "Main"), wallet("w-main", "Main")] as never,
        archivedWallets: [real("m-old", "Old")] as never,
      });
    });

    afterEach(() => {
      useUi.setState({ mode: "simulation" });
    });

    it("starts a new Wallet block with a wallet of the mode's own vault", () => {
      const startsWith = (mode: "simulation" | "fork" | "testnet" | "mainnet") => {
        useUi.setState({ mode });
        return node(addBlock("wallet.select", { x: 0, y: 0 })).config;
      };
      expect(startsWith("mainnet")).toMatchObject({ walletId: "m-main" });
      expect(startsWith("fork")).toMatchObject({ walletId: "w-main" });
      expect(startsWith("testnet")).toMatchObject({ walletId: "w-main" });
      expect(startsWith("simulation")).toMatchObject({ walletId: "w-main" });
      // Never the other vault's: the block asks instead.
      useRunner.setState({ wallets: [real("m-main", "Main")] as never });
      expect(startsWith("fork")).toMatchObject({ walletId: "" });
      expect(startsWith("simulation")).toMatchObject({ walletId: "m-main" });
    });

    it("names the other vault's wallet a block holds, and picks one of its own", async () => {
      useUi.setState({ mode: "fork" });
      const id = open("wallet.select", { walletId: "m-main" });
      render(<PropertiesTab />);
      const picker = screen.getByRole("combobox", { name: /wallet/i });
      expect(picker).toHaveDisplayValue("Main · mainnet");
      await userEvent.selectOptions(picker, "Main");
      expect(node(id).config).toMatchObject({ walletId: "w-main" });
    });

    it("says mainnet once in a list, also for a removed wallet, and lets each be unticked", async () => {
      useUi.setState({ mode: "fork" });
      const id = open("list.wallets", { use: "chosen", walletIds: ["m-main", "m-old", "w-main"] });
      render(<PropertiesTab />);
      await userEvent.click(screen.getByRole("checkbox", { name: "Main · mainnet" }));
      await userEvent.click(screen.getByRole("checkbox", { name: "Old · mainnet (removed)" }));
      expect(node(id).config).toMatchObject({ walletIds: ["w-main"] });
    });
  });
});
