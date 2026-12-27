import { encodeValue, nativeToken } from "@hilo/graph";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Client from "./client";
import { runnerFetch } from "./client";
import { refreshBalances, useRunner, watchBalances } from "./runner-store";

vi.mock("./client", async (original) => ({
  ...(await original<typeof Client>()),
  runnerFetch: vi.fn(),
}));

const fetchMock = vi.mocked(runnerFetch);
let clock = Date.now();
const ANSWER = {
  balances: [
    {
      walletId: "b",
      balance: encodeValue({
        type: "amount",
        value: { raw: 1_500_000_000n, decimals: 9, token: nativeToken("solana-devnet") },
      }).value,
    },
  ],
  limitedAt: 1_000,
};

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("balance refresh", () => {
  let stop: (() => void) | undefined;

  beforeEach(() => {
    // Each test opens the panel a minute after the last: balances are read again.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime((clock += 60_000));
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(ANSWER);
    setVisibility("visible");
    useRunner.setState({
      wallets: [
        { id: "b", vault: "development", family: "solana", index: 0, address: "x", label: "Sol" },
      ],
      balanceChain: "solana-devnet",
    });
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.useRealTimers();
  });

  it("reads nothing while no wallet panel shows balances, then catches up when one does", async () => {
    await refreshBalances();
    await refreshBalances();
    expect(fetchMock).not.toHaveBeenCalled();
    stop = watchBalances();
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    expect(useRunner.getState().rpcLimitedAt).toBe(1_000);
    // Reopened at once, the panel shows what it just read.
    stop();
    stop = watchBalances();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("waits for a hidden tab to show again", async () => {
    stop = watchBalances();
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    setVisibility("hidden");
    await refreshBalances();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    setVisibility("visible");
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
  });

  it("keeps the last balances when a refresh fails, and says they may be old", async () => {
    stop = watchBalances();
    await vi.waitFor(() => {
      expect(useRunner.getState().balances.size).toBe(1);
    });
    fetchMock.mockRejectedValueOnce(new Error("The RPC is limiting requests."));
    await refreshBalances();
    expect(useRunner.getState().balances.size).toBe(1);
    expect(useRunner.getState().balanceError).toBe(
      "Balances may be out of date: The RPC is limiting requests.",
    );
  });
});
