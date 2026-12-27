import { GraphSchema, type Graph } from "@hilo/graph";
import { beforeEach, describe, expect, it } from "vitest";
import { useRunner } from "../runner/runner-store";
import { issuesOf } from "./issues";

const MAIN = {
  id: "w-main",
  vault: "development",
  family: "evm",
  index: 0,
  address: `0x${"ab".repeat(20)}`,
  label: "Main",
} as const;

/** An On Run trigger and a Wallet block that picks `walletId`. */
function script(walletId: string): Graph {
  return GraphSchema.parse({
    schemaVersion: 1,
    id: "scr_pick",
    name: "Pick",
    settings: { chainDefault: "anvil-base-fork" },
    nodes: [
      { id: "start", type: "trigger.onRun", position: { x: 0, y: 0 } },
      { id: "w", type: "wallet.select", position: { x: 0, y: 200 }, config: { walletId } },
    ],
    edges: [],
  });
}

const codes = (walletId: string): string[] => issuesOf(script(walletId)).map(({ code }) => code);

describe("a block that names a wallet Hilo does not have", () => {
  beforeEach(() => {
    useRunner.setState({
      connection: { state: "connected", version: "0.4.0", mainnetEnabled: false },
      wallets: [MAIN],
      archivedWallets: [],
      walletsKnown: true,
    });
  });

  it("is reported once the runner's wallets are known, as after the vault reset", () => {
    expect(codes("w-main")).not.toContain("unknown-wallet");
    expect(codes("w-gone")).toContain("unknown-wallet");
    useRunner.setState({ wallets: [] });
    expect(codes("w-main")).toContain("unknown-wallet");
  });

  it("is not reported before the lists arrive, or while the runner is away", () => {
    useRunner.setState({ walletsKnown: false });
    expect(codes("w-gone")).not.toContain("unknown-wallet");
    useRunner.setState({
      walletsKnown: true,
      connection: { state: "offline", reason: "Runner is not reachable." },
    });
    expect(codes("w-gone")).not.toContain("unknown-wallet");
  });
});
