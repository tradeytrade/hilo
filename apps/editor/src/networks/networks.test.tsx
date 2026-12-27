import {
  GraphSchema,
  NETWORKS,
  STABLECOINS,
  encodeValue,
  nativeToken,
  parseAmount,
  type Graph,
} from "@hilo/graph";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { withSetting } from "../canvas/values/config-fields";
import { undo, useDocStore, type Json } from "../document/doc-store";
import { issuesOf } from "../document/issues";
import { useRunner } from "../runner/runner-store";
import { networkProblem, placeName } from "../shell/modes";
import { useUi } from "../ui-store";
import { followScriptNetwork } from "./follow-network";
import { NetworkSelect } from "./network-select";

/** Buys Base's USDC with ETH, and names a token Hilo does not know. */
function baseScript(): Graph {
  return GraphSchema.parse({
    schemaVersion: 1,
    id: "scr_move",
    name: "Move me",
    settings: { chainDefault: "anvil-base-fork" },
    nodes: [
      {
        id: "buy",
        type: "action.buyToken",
        position: { x: 0, y: 0 },
        literals: {
          token: encodeValue({ type: "token", value: STABLECOINS["anvil-base-fork"] ?? never() })
            .value,
          amount: encodeValue({
            type: "amount",
            value: parseAmount("0.5", nativeToken("anvil-base-fork")),
          }).value,
        },
      },
      {
        id: "token",
        type: "data.token",
        position: { x: 0, y: 200 },
        config: { address: `0x${"12".repeat(20)}` },
      },
    ],
    edges: [],
  });
}

function never(): never {
  throw new Error("No stablecoin.");
}

const literals = (): Record<string, Json> => useDocStore.getState().doc.nodes[0]?.literals ?? {};

describe("the script's network", () => {
  beforeEach(() => {
    useUi.setState({ mode: "simulation" });
    useRunner.setState({
      connection: { state: "offline", reason: "" },
      runningForks: undefined,
      wallets: [],
    });
    useDocStore.getState().load(baseScript());
  });

  it("lists every network by the name the mode gives it", async () => {
    useUi.setState({ mode: "testnet" });
    render(<NetworkSelect />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Network: Base Sepolia" }));
    expect(screen.getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([
      "Base Sepolia",
      "Arbitrum Sepolia",
      "OP Sepolia",
      "Polygon Amoy",
      "BNB Chain Testnet",
      "Ethereum Sepolia",
      "Solana Devnet",
    ]);
    for (const { key } of NETWORKS) {
      expect(networkProblem("testnet", key)).toBeUndefined();
    }
    expect(placeName("simulation", "bnb")).toBe("BNB Chain");
  });

  it("moves the coin and the stablecoin along, in one undo step", async () => {
    render(<NetworkSelect />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Network: Base" }));
    await user.click(screen.getByRole("menuitemradio", { name: "BNB Chain" }));
    expect(useDocStore.getState().doc.settings.chainDefault).toBe("anvil-bnb-fork");
    expect(literals()).toMatchObject({
      token: { symbol: "USDT" },
      amount: { token: { symbol: "BNB" } },
    });
    undo();
    expect(useDocStore.getState().doc).toEqual(baseScript());
  });

  it("marks the forks that are not running, and refuses a network without a fork", async () => {
    useUi.setState({ mode: "fork" });
    useRunner.setState({
      connection: { state: "connected", version: "1", mainnetEnabled: false },
      runningForks: undefined,
    });
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response(JSON.stringify({ running: ["anvil-base-fork"] }))),
    );
    render(<NetworkSelect />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Network: Base fork" }));
    expect(screen.getByRole("menuitemradio", { name: "Base fork" })).toBeInTheDocument();
    expect(
      await screen.findByRole("menuitemradio", {
        name: /^Polygon fork.*Not running\. Start it with pnpm fork polygon$/,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitemradio", { name: /Ethereum has no local fork in Hilo$/ }),
    ).toHaveAttribute("aria-disabled", "true");
    vi.unstubAllGlobals();
  });

  it("says when a block still uses a wallet of the other family", () => {
    useRunner.setState({
      wallets: [
        { id: "sol", vault: "development", family: "solana", index: 0, address: "x", label: "Sol" },
      ],
    });
    const script = GraphSchema.parse({
      schemaVersion: 1,
      id: "scr_sol",
      name: "Solana script",
      settings: { chainDefault: "solana-fork" },
      nodes: [
        { id: "w", type: "wallet.select", position: { x: 0, y: 0 }, config: { walletId: "sol" } },
        { id: "b", type: "wallet.getBalance", position: { x: 300, y: 0 } },
      ],
      edges: [{ id: "e", from: { node: "w", pin: "wallet" }, to: { node: "b", pin: "wallet" } }],
    });
    const mixed = (): string[] =>
      issuesOf(useDocStore.getState().doc)
        .filter(({ code }) => code === "mixed-families")
        .map(({ message }) => message);
    useDocStore.getState().load(script);
    expect(mixed()).toEqual([]);
    useDocStore.getState().setNetwork("base");
    expect(mixed()).toEqual([
      expect.stringMatching(/^Wallet uses a Solana wallet, but .* is EVM\./),
    ]);
  });

  it("keeps the wallets panel on the script's network and mode", () => {
    const stop = followScriptNetwork();
    const shown = (): string => useRunner.getState().balanceChain;
    expect(shown()).toBe("anvil-base-fork");
    useDocStore.getState().setNetwork("polygon");
    expect(shown()).toBe("anvil-polygon-fork");
    useUi.setState({ mode: "testnet" });
    expect(shown()).toBe("polygon-amoy");
    // Chosen by hand: an edit to the script does not take it back.
    useRunner.setState({ balanceChain: "base-sepolia" });
    useDocStore.getState().rename("Other name");
    expect(shown()).toBe("base-sepolia");
    stop();
  });

  it("notes where a token was left, until its address is edited", () => {
    useDocStore.getState().setNetwork("arbitrum");
    const moved = useDocStore.getState().doc.nodes[1]?.config ?? {};
    expect(moved).toMatchObject({ addressNetwork: "base" });
    const address = `0x${"34".repeat(20)}`;
    expect(withSetting("data.token", moved, "address", address)).toEqual({ address });
    expect(withSetting("data.token", moved, "other", 1)).toHaveProperty("addressNetwork");
  });
});
