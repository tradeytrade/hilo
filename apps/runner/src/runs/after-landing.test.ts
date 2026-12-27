import { ChainError } from "@hilo/chain";
import { endsBatch } from "@hilo/engine";
import { afterEach, describe, expect, it, vi } from "vitest";
import { afterLanding } from "./after-landing";

describe("reading what a landed swap gave", () => {
  const { signal } = new AbortController();
  const lagging = (): Promise<bigint> => Promise.reject(new ChainError("header not found"));

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("asks a node that lags behind the block again", async () => {
    const read = vi.fn(lagging).mockImplementation(() => Promise.resolve(7n));
    read.mockImplementationOnce(lagging).mockImplementationOnce(lagging);
    expect(await afterLanding(read, "USDC", signal, 1)).toBe(7n);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("says that the swap landed when the RPC stays silent, and ends a batch", async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => (now += 20_000));
    const error: unknown = await afterLanding(lagging, "USDC", signal, 1).catch(
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ outcomeUnknown: true });
    expect((error as Error).message).toMatch(/^The swap landed, but .* how much USDC/);
    expect(endsBatch(error)).toBe(true);
  });
});
