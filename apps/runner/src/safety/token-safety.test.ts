import type { ChainClients, V3Deployment } from "@hilo/chain";
import type { TokenRef } from "@hilo/graph";
import { describe, expect, it, vi } from "vitest";
import type { TokenFindings } from "./risk-score";
import { TokenSafety, type OpenSandbox } from "./token-safety";

const SECRET_URL = "https://base-sepolia.example/v2/SECRET-API-KEY";
const TOKEN: TokenRef = {
  chainId: 84532,
  address: "0x1111111111111111111111111111111111111111",
  symbol: "FAKE",
  decimals: 18,
};

const chains = {
  keyOf: () => "base-sepolia",
  tokenInfo: (_key: string, address: string) =>
    Promise.resolve(address === "native" ? { symbol: "ETH" } : { symbol: "REAL" }),
  dex: () => Promise.resolve({} as V3Deployment),
  sandboxSource: () => Promise.resolve(SECRET_URL),
} as unknown as ChainClients;

const findings: TokenFindings = {
  bought: true,
  sold: true,
  failure: undefined,
  buyTaxPct: 0,
  sellTaxPct: 0,
  poolNative: 20,
  coin: { symbol: "ETH", scale: 1 },
  owner: undefined,
  powers: [],
  upgradeable: false,
};

function sandboxes(check: () => Promise<TokenFindings>): {
  open: OpenSandbox;
  closed: () => number;
} {
  let closed = 0;
  return {
    open: () =>
      Promise.resolve({
        check,
        close: () => {
          closed += 1;
          return Promise.resolve();
        },
      }),
    closed: () => closed,
  };
}

describe("TokenSafety", () => {
  const signal = new AbortController().signal;

  it("scores what the sandbox found, and closes it", async () => {
    const { open, closed } = sandboxes(() => Promise.resolve(findings));
    expect(await new TokenSafety(chains, open).check(TOKEN, signal)).toMatchObject({
      riskScore: 0,
      sellable: true,
    });
    expect(closed()).toBe(1);
  });

  it("fails, never passes, when the sandbox breaks, without quoting the RPC URL", async () => {
    const { open, closed } = sandboxes(() =>
      Promise.reject(new Error(`fetch failed for ${SECRET_URL}\nstack...`)),
    );
    const checking = new TokenSafety(chains, open).check(TOKEN, signal);
    await expect(checking).rejects.toThrow(
      "The safety check of REAL could not finish: fetch failed for the network's RPC. It counts as failed; try again.",
    );
    expect(closed()).toBe(1);
  });

  it("names the token from the chain, not from the script", async () => {
    const { open } = sandboxes(() => Promise.reject(new Error("x")));
    await expect(new TokenSafety(chains, open).check(TOKEN, signal)).rejects.toThrow(/of REAL/);
  });

  it("explains when the private fork cannot start", async () => {
    const open: OpenSandbox = () =>
      Promise.reject(new Error(`anvil exited early with code 1.\n${SECRET_URL}`));
    await expect(new TokenSafety(chains, open).check(TOKEN, signal)).rejects.toThrow(
      /^Could not start a private fork for the safety check: anvil exited early with code 1\.$/,
    );
  });

  it("fails a check that takes too long", async () => {
    vi.useFakeTimers();
    try {
      const { open, closed } = sandboxes(() => new Promise<TokenFindings>(() => undefined));
      const checking = new TokenSafety(chains, open).check(TOKEN, signal);
      const outcome = expect(checking).rejects.toThrow(
        /took longer than 120 s, so it counts as failed/,
      );
      await vi.advanceTimersByTimeAsync(120_001);
      await outcome;
      expect(closed()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("checks one token at a time", async () => {
    let running = 0;
    let most = 0;
    const { open } = sandboxes(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return findings;
    });
    const safety = new TokenSafety(chains, open);
    await Promise.all([safety.check(TOKEN, signal), safety.check(TOKEN, signal)]);
    expect(most).toBe(1);
  });

  it("needs no check for the native coin", async () => {
    const open = vi.fn<OpenSandbox>();
    expect(
      await new TokenSafety(chains, open).check({ ...TOKEN, address: "native" }, signal),
    ).toMatchObject({ riskScore: 0, sellable: true });
    expect(open).not.toHaveBeenCalled();
  });
});
